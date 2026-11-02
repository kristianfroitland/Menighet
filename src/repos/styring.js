const { pool } = require('../db');

/**
 * Hvem som styrer et møte akkurat nå (v1.69). Bare én om gangen, så to ikke trykker «Neste» hver sin gang.
 *
 * Den som åpner styringen uten at noen styrer, får den. Styrer en annen, ber siden om styringen av seg selv
 * (`be: 'auto'`), og den som styrer, får spørsmålet: ja gir den fra seg med én gang, nei beholder den, og uten
 * svar innen `TIDSFRIST_SEK` tar den nye over. Styringssiden sender en puls hvert par sekunder, så alt dette
 * skjer i `puls`, uansett hvem av dem som spør først. Radlåsen gjør at to samtidige får ett svar.
 *
 * Tilgangen til ruten (`kreverMoteRedigering`) sjekkes før dette. Her avgjøres bare HVEM av dem som styrer.
 * Tidene måles i databasen, så testene kan flytte dem uten å vente.
 */
const TIDSFRIST_SEK = 60;
// Så lenge må den som styrer være borte før neste slipper inn uten spørsmål. Over et minutt, for en fane i
// bakgrunnen (for eksempel når live-visningen er åpen ved siden av) får nettleseren til å pulse bare én gang i minuttet.
const BORTE_SEK = 90;
// Den som ber, ser på siden og venter. Kort, så styringen ikke går til en som har gått igjen.
const ONSKER_BORTE_SEK = 15;
// Fikk personen nei, eller mistet styringen, ber ikke siden om den av seg selv før dette er gått. Knappen virker
// likevel. Uten dette ba siden til den som mistet styringen, om den tilbake med én gang, og med to åpne sider
// hoppet styringen fram og tilbake hvert minutt uten at noen rørte noe.
const AVSLATT_PAUSE_SEK = 300;

const RAD = `SELECT s.*,
        TIMESTAMPDIFF(SECOND, s.sist_sett, NOW()) AS siden,
        TIMESTAMPDIFF(SECOND, s.onsket_tid, NOW()) AS ventet,
        TIMESTAMPDIFF(SECOND, s.onsker_sist_sett, NOW()) AS onsker_siden,
        TIMESTAMPDIFF(SECOND, s.avslatt_tid, NOW()) AS avslatt_siden,
        TIMESTAMPDIFF(SECOND, s.mistet_tid, NOW()) AS mistet_siden
   FROM mote_styring s`;

const NY_STYRER = 'user_id = ?, sist_sett = NOW(), onsker_user_id = NULL, onsket_tid = NULL, onsker_sist_sett = NULL';
const MISTET = 'mistet_user_id = ?, mistet_tid = NOW()';

/**
 * Kjører `gjor` med møtet låst, én om gangen per møte. null hvis møtet ikke finnes i organisasjonen.
 *
 * Låsen på møteraden MÅ være det første i transaksjonen. En vanlig SELECT først gir MariaDB et øyeblikksbilde,
 * og FOR UPDATE på en rad en annen har endret etter det, feiler da med «Record has changed since last read»
 * (innodb_snapshot_isolation, på fra 11.6). INSERT IGNORE fulgt av FOR UPDATE på styringsraden alene gir vranglås.
 */
async function medLaas(tenantId, meetingId, userId, gjor) {
    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();
        const [moter] = await tilkobling.query('SELECT id FROM meetings WHERE tenant_id = ? AND id = ? FOR UPDATE', [tenantId, meetingId]);
        if (moter.length === 0) {
            await tilkobling.rollback();
            return null;
        }
        const id = moter[0].id;
        await tilkobling.query('INSERT IGNORE INTO mote_styring (meeting_id, user_id, sist_sett) VALUES (?, ?, NOW())', [id, userId]);
        const [[rad]] = await tilkobling.query(`${RAD} WHERE s.meeting_id = ? FOR UPDATE`, [id]);
        const svar = await gjor(tilkobling, rad, id);
        await tilkobling.commit();
        return svar;
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
}

async function navnPa(tenantId, ...ider) {
    const gyldige = ider.filter(Boolean);
    if (gyldige.length === 0) return {};
    const [rader] = await pool.query('SELECT id, navn FROM users WHERE tenant_id = ? AND id IN (?)', [tenantId, gyldige]);
    return Object.fromEntries(rader.map((r) => [r.id, r.navn]));
}

/** Tilstanden sett fra `userId`, slik siden trenger den. */
async function tilSvar(tenantId, userId, { styrer, onsker, ventet, avslatt }) {
    const navn = await navnPa(tenantId, styrer, onsker);
    const sekunder = onsker ? Math.max(0, TIDSFRIST_SEK - ventet) : null;
    if (styrer === userId) {
        return { status: 'min', min: true, styrer: navn[styrer], foresporsel: onsker ? { navn: navn[onsker], sekunder } : null };
    }
    if (onsker === userId) return { status: 'venter', min: false, styrer: navn[styrer], sekunder };
    return { status: avslatt ? 'avslatt' : 'annen', min: false, styrer: navn[styrer], onsker: onsker ? navn[onsker] : null };
}

/**
 * Hovedfunksjonen, fra sidens puls og før hver handling. `be`: 'auto' ber om styringen når siden åpnes, men
 * ikke rett etter et nei. 'ja' er knappen, og ber uansett. Uten `be` (null) ber den aldri om noe, bare ser.
 */
async function puls(tenantId, meetingId, userId, { be = null } = {}) {
    return medLaas(tenantId, meetingId, userId, async (tilkobling, rad, id) => {
        let styrer = rad.user_id;
        let onsker = rad.onsker_user_id;
        let ventet = rad.ventet;

        const overta = async (nyStyrer) => {
            await tilkobling.query(`UPDATE mote_styring SET ${NY_STYRER}, ${MISTET} WHERE meeting_id = ?`, [nyStyrer, styrer, id]);
            styrer = nyStyrer;
            onsker = null;
        };

        // Den som ba, har gått igjen: da er det ingen å gi styringen til.
        if (onsker && onsker !== userId && rad.onsker_siden >= ONSKER_BORTE_SEK) {
            await tilkobling.query('UPDATE mote_styring SET onsker_user_id = NULL, onsket_tid = NULL, onsker_sist_sett = NULL WHERE meeting_id = ?', [id]);
            onsker = null;
        }

        if (onsker && ventet >= TIDSFRIST_SEK) {
            await overta(onsker);
        } else if (styrer !== userId && rad.siden >= BORTE_SEK) {
            await overta(onsker || userId);
        }

        if (styrer === userId) {
            await tilkobling.query('UPDATE mote_styring SET sist_sett = NOW() WHERE meeting_id = ?', [id]);
        } else if (onsker === userId) {
            await tilkobling.query('UPDATE mote_styring SET onsker_sist_sett = NOW() WHERE meeting_id = ?', [id]);
        } else if (!onsker) {
            const nylig = (rad.avslatt_user_id === userId && rad.avslatt_siden < AVSLATT_PAUSE_SEK)
                || (rad.mistet_user_id === userId && rad.mistet_siden < AVSLATT_PAUSE_SEK);
            if (be === 'ja' || (be === 'auto' && !nylig)) {
                await tilkobling.query(
                    `UPDATE mote_styring SET onsker_user_id = ?, onsket_tid = NOW(), onsker_sist_sett = NOW(),
                            avslatt_user_id = NULL, avslatt_tid = NULL WHERE meeting_id = ?`, [userId, id]
                );
                onsker = userId;
                ventet = 0;
                return tilSvar(tenantId, userId, { styrer, onsker, ventet, avslatt: false });
            }
        }
        const avslatt = rad.avslatt_user_id === userId && rad.avslatt_siden < AVSLATT_PAUSE_SEK;
        return tilSvar(tenantId, userId, { styrer, onsker, ventet, avslatt });
    });
}

/** Svaret fra den som styrer. Bare den, og bare når noen faktisk venter. */
async function svar(tenantId, meetingId, userId, ja) {
    return medLaas(tenantId, meetingId, userId, async (tilkobling, rad, id) => {
        if (rad.user_id === userId && rad.onsker_user_id) {
            if (ja) {
                await tilkobling.query(`UPDATE mote_styring SET ${NY_STYRER}, ${MISTET} WHERE meeting_id = ?`, [rad.onsker_user_id, userId, id]);
            } else {
                await tilkobling.query(
                    `UPDATE mote_styring SET avslatt_user_id = onsker_user_id, avslatt_tid = NOW(),
                            onsker_user_id = NULL, onsket_tid = NULL, onsker_sist_sett = NULL WHERE meeting_id = ?`, [id]
                );
            }
        }
        return true;
    });
}

/** Personen går: den som styrer, slipper (til den som venter, ellers ingen), og den som ber, trekker det. */
async function slipp(tenantId, meetingId, userId) {
    return medLaas(tenantId, meetingId, userId, async (tilkobling, rad, id) => {
        if (rad.user_id === userId) {
            if (rad.onsker_user_id && rad.onsker_siden < ONSKER_BORTE_SEK) {
                await tilkobling.query(`UPDATE mote_styring SET ${NY_STYRER} WHERE meeting_id = ?`, [rad.onsker_user_id, id]);
            } else {
                await tilkobling.query('DELETE FROM mote_styring WHERE meeting_id = ?', [id]);
            }
        } else if (rad.onsker_user_id === userId) {
            await tilkobling.query('UPDATE mote_styring SET onsker_user_id = NULL, onsket_tid = NULL, onsker_sist_sett = NULL WHERE meeting_id = ?', [id]);
        }
        return true;
    });
}

/** Bare lesing, til når siden tegnes: en side som åpnes (også av en crawler) skal ikke endre noe. */
async function les(tenantId, meetingId, userId) {
    const [rader] = await pool.query(`${RAD} JOIN meetings m ON m.id = s.meeting_id WHERE m.tenant_id = ? AND s.meeting_id = ?`, [tenantId, meetingId]);
    const rad = rader[0];
    if (!rad || rad.user_id === userId || rad.siden >= BORTE_SEK) return { min: true, styrer: null };
    const navn = await navnPa(tenantId, rad.user_id);
    return { min: false, styrer: navn[rad.user_id] };
}

module.exports = { puls, svar, slipp, les, TIDSFRIST_SEK, BORTE_SEK, ONSKER_BORTE_SEK, AVSLATT_PAUSE_SEK };

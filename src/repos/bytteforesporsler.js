const { pool } = require('../db');
const { startsvarFor } = require('./tenants');

/**
 * Bytteforespørsler: en frivillig legger ut vakten sin, en annen tar den.
 *
 * Alt her er tenant-scopet på vanlig måte. Den viktige delen er taOver():
 * to personer kan trykke «jeg tar den» i samme sekund, og da må nøyaktig én
 * av dem vinne.
 */

/** Åpne forespørsler for ett møte, med navn på rolle og avsender. */
async function hentApneForMote(tenantId, meetingId) {
    const [rader] = await pool.query(
        `SELECT b.*, r.navn AS rolle_navn, u.navn AS fra_navn
           FROM bytteforesporsler b
           JOIN staffing_roles r ON r.id = b.role_id
           JOIN users u ON u.id = b.fra_user_id
          WHERE b.tenant_id = ? AND b.meeting_id = ? AND b.status = 'apen'
          ORDER BY b.opprettet`,
        [tenantId, meetingId]
    );
    return rader;
}

/** Alle åpne forespørsler i organisasjonen — for oversikten på forsiden. */
async function hentApne(tenantId) {
    const [rader] = await pool.query(
        `SELECT b.*, r.navn AS rolle_navn, u.navn AS fra_navn,
                m.dato, m.tid, m.tittel AS mote_tittel
           FROM bytteforesporsler b
           JOIN staffing_roles r ON r.id = b.role_id
           JOIN users u ON u.id = b.fra_user_id
           JOIN meetings m ON m.id = b.meeting_id
          WHERE b.tenant_id = ? AND b.status = 'apen' AND m.dato >= CURDATE()
          ORDER BY m.dato, m.tid`,
        [tenantId]
    );
    return rader;
}

async function finn(tenantId, id) {
    const [rader] = await pool.query(
        'SELECT * FROM bytteforesporsler WHERE tenant_id = ? AND id = ?',
        [tenantId, id]
    );
    return rader[0] || null;
}

/**
 * Oppretter en forespørsel — men bare hvis personen faktisk står oppført på
 * rollen, og ikke allerede har en åpen forespørsel for den.
 * Returnerer id, eller null hvis den ikke ble opprettet.
 */
async function opprett(tenantId, meetingId, roleId, fraUserId, begrunnelse) {
    const [[eksisterende]] = await pool.query(
        `SELECT COUNT(*) AS antall FROM bytteforesporsler
          WHERE tenant_id = ? AND meeting_id = ? AND role_id = ? AND fra_user_id = ? AND status = 'apen'`,
        [tenantId, meetingId, roleId, fraUserId]
    );
    if (eksisterende.antall > 0) return null;

    // Man kan ikke gi bort en vakt man ikke har.
    const [[tildelt]] = await pool.query(
        'SELECT COUNT(*) AS antall FROM tildelinger WHERE meeting_id = ? AND role_id = ? AND user_id = ?',
        [meetingId, roleId, fraUserId]
    );
    if (tildelt.antall === 0) return null;

    const [res] = await pool.query(
        `INSERT INTO bytteforesporsler (tenant_id, meeting_id, role_id, fra_user_id, begrunnelse)
         VALUES (?, ?, ?, ?, ?)`,
        [tenantId, meetingId, roleId, fraUserId, (begrunnelse || '').trim().slice(0, 500) || null]
    );
    return res.insertId;
}

/** Avsenderen ombestemmer seg. Kun egen forespørsel, og kun mens den er åpen. */
async function trekk(tenantId, id, fraUserId) {
    const [res] = await pool.query(
        `UPDATE bytteforesporsler SET status = 'trukket', lost_tidspunkt = NOW()
          WHERE tenant_id = ? AND id = ? AND fra_user_id = ? AND status = 'apen'`,
        [tenantId, id, fraUserId]
    );
    return res.affectedRows > 0;
}

/**
 * Én person overtar vakten.
 *
 * Hele poenget ligger i `AND status = 'apen'` i UPDATE-en: trykker to
 * personer samtidig, vinner den som kommer først til databasen, og den andre
 * treffer null rader og får beskjed om at noen var raskere. Uten det ville
 * begge fått «du har tatt vakten», mens bare den siste faktisk sto oppført.
 *
 * Selve bytte av tildeling skjer i samme transaksjon: blir noe av dette
 * avbrutt, skal vakten aldri stå uten eier ELLER ha to eiere.
 *
 * @returns {'ok'|'ok_dobbeltbooket'|'opptatt'|'ikke_apen'|'ikke_lenger_aktuell'}
 */
async function taOver(tenantId, id, tilUserId) {
    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();

        const [rader] = await tilkobling.query(
            `SELECT * FROM bytteforesporsler
              WHERE tenant_id = ? AND id = ? AND status = 'apen' FOR UPDATE`,
            [tenantId, id]
        );
        const forespørsel = rader[0];
        if (!forespørsel) {
            await tilkobling.rollback();
            return 'ikke_apen';
        }

        // Står personen alt på møtet i en ANNEN rolle?
        //
        // Dette blokkerte tidligere overtakelsen helt, med begrunnelsen «samme
        // regel som bemanningsskjemaet håndhever». Den begrunnelsen sluttet å
        // være sann da matrisen kom: der er to roller samme dag LOV, men
        // flagges (se `siler` i src/bemanning.js). Resultatet var at en
        // ansvarlig kunne sette samme person på to roller, mens personen selv
        // ikke fikk lov til å ta over den andre — to regler for samme sak.
        //
        // Nå følger vi matrisen: det tillates, men den som trykker får vite
        // det, slik at et uhell ikke går ubemerket forbi.
        const [[alt]] = await tilkobling.query(
            'SELECT COUNT(*) AS antall FROM tildelinger WHERE meeting_id = ? AND user_id = ?',
            [forespørsel.meeting_id, tilUserId]
        );
        const alleredePaaMotet = alt.antall > 0;

        // Står avsenderen fortsatt på rollen? Ligger forespørselen ute en
        // stund, kan en ansvarlig ha rukket å sette inn en annen i mellomtiden.
        // Da finnes det ingen ledig vakt å overta, og uten denne sjekken ble
        // den som trykket lagt inn PÅ TOPPEN av erstatteren — rollen sto igjen
        // med to personer, og begge trodde de hadde den. Forespørselen lukkes
        // som «trukket» så den forsvinner fra oversikten i stedet for å friste
        // neste person. Raden er låst av FOR UPDATE over, så ingen kan svare
        // på den samtidig.
        const [[fortsattTildelt]] = await tilkobling.query(
            'SELECT COUNT(*) AS antall FROM tildelinger WHERE meeting_id = ? AND role_id = ? AND user_id = ?',
            [forespørsel.meeting_id, forespørsel.role_id, forespørsel.fra_user_id]
        );
        if (fortsattTildelt.antall === 0) {
            await tilkobling.query(
                "UPDATE bytteforesporsler SET status = 'trukket', lost_tidspunkt = NOW() WHERE id = ?",
                [id]
            );
            await tilkobling.commit();
            return 'ikke_lenger_aktuell';
        }

        const [res] = await tilkobling.query(
            `UPDATE bytteforesporsler SET status = 'tatt', til_user_id = ?, lost_tidspunkt = NOW()
              WHERE id = ? AND status = 'apen'`,
            [tilUserId, id]
        );
        if (res.affectedRows === 0) {
            await tilkobling.rollback();
            return 'opptatt';
        }

        // Vakten flyttes. Svaret nullstilles til 'venter': den nye personen
        // har ikke sagt ja ennå, og skal få det samme spørsmålet som alle
        // andre i stedet for å arve forgjengerens avbud.
        //
        // At slettingen faktisk traff en rad er en REELL sjekk, ikke en
        // formalitet: står avsenderen ikke lenger på rollen, har en ansvarlig
        // rukket å sette inn en annen mens forespørselen lå ute. Da er det
        // ingen ledig vakt å overta, og uten dette ble den som trykket lagt
        // inn PÅ TOPPEN av erstatteren — rollen sto igjen med to personer og
        // begge trodde de hadde den. Forespørselen lukkes som «trukket», så
        // den forsvinner fra oversikten i stedet for å friste neste person.
        await tilkobling.query(
            'DELETE FROM tildelinger WHERE meeting_id = ? AND role_id = ? AND user_id = ?',
            [forespørsel.meeting_id, forespørsel.role_id, forespørsel.fra_user_id]
        );
        // Den som tar over en vakt følger samme regel som alle andre
        // tildelinger: bekreftet med en gang i menigheter uten ja/nei.
        const startsvar = await startsvarFor(tenantId);
        await tilkobling.query(
            `INSERT INTO tildelinger (meeting_id, role_id, user_id, svar) VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE svar = VALUES(svar)`,
            [forespørsel.meeting_id, forespørsel.role_id, tilUserId, startsvar]
        );

        await tilkobling.commit();
        // Skiller de to utfallene så den som trykket kan få vite at hen nå
        // står på to roller — vakten er overtatt i begge tilfeller.
        return alleredePaaMotet ? 'ok_dobbeltbooket' : 'ok';
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
}

module.exports = { hentApneForMote, hentApne, finn, opprett, trekk, taOver };

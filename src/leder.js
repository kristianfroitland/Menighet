/**
 * Hvem som kjører tidsjobbene (v1.95).
 *
 * Med flere prosesser skal bare én av dem sende påminnelser, synke kalendere, fylle fram faste møter, rydde og sende
 * webhookkøen; ellers ble alt gjort like mange ganger som det er prosesser. Den som holder en navngitt lås i MariaDB
 * (`GET_LOCK` på en EGEN tilkobling, ikke i poolen), er lederen. Dør prosessen eller tilkoblingen, slipper databasen låsen
 * av seg selv, og en annen prosess tar den innen `LEDER_SJEKK_MS` (10 s).
 *
 * Uten REDIS_URL (én prosess) er prosessen alltid lederen, som før. Med REDIS_URL brukes låsen også når Redis ikke svarer:
 * ellers ville alle prosessene som startet mens Redis var nede, kjørt jobbene. Nodedash setter NODEDASH_INSTANCES til antall
 * prosesser appen kjører i: er det over 1, brukes låsen også uten REDIS_URL (noen har skrudd på flere prosesser før Redis), så
 * påminnelser og webhooks ikke går ut flere ganger, og feilloggen sier fra. Låsens navn har databasens navn i seg, så to
 * installasjoner på samme databasetjener ikke tar hverandres; `LEDER_LAAS` overstyrer (testene).
 *
 * Det som gjelder hver prosess sine EGNE tilkoblinger (minuttsjekken i live og intercomen, hjerteslag, feilloggen), er
 * ikke tidsjobber og kjører i alle.
 */
const mysql = require('mysql2/promise');
const { config } = require('./config');
const delt = require('./delt');

let leder = false;
let tilkobling = null;
let timer = null;
const navn = () => process.env.LEDER_LAAS || `showflow-jobber:${config.db.navn}`;
/** Satt opp for flere prosesser (REDIS_URL eller flere prosesser i Nodedash), uansett om Redis svarer. */
const prosesser = () => Number(process.env.NODEDASH_INSTANCES) || 1;
const flere = () => !!process.env.REDIS_URL || prosesser() > 1;

/** Skal denne prosessen kjøre tidsjobbene nå? */
function erLeder() {
    return !flere() || leder;
}

function lukk() {
    const t = tilkobling;
    tilkobling = null;
    leder = false;
    if (t) t.destroy();
}

async function forsok() {
    if (leder) {
        // Låsen hører til tilkoblingen: lever den, er vi fortsatt lederen.
        try {
            await tilkobling.query('SELECT 1');
            return;
        } catch {
            console.warn('Tidsjobbene: mistet tilkoblingen med låsen; prøver igjen.');
            lukk();
        }
    }
    try {
        if (!tilkobling) {
            tilkobling = await mysql.createConnection({
                host: config.db.host, port: config.db.port, user: config.db.bruker, password: config.db.passord, database: config.db.navn,
            });
            tilkobling.on('error', () => lukk());
        }
        const [[rad]] = await tilkobling.query('SELECT GET_LOCK(?, 0) AS fikk', [navn()]);
        if (Number(rad.fikk) === 1) {
            leder = true;
            console.log(`Tidsjobbene kjører i denne prosessen (${delt.PROSESS}).`);
        }
    } catch (feil) {
        console.warn('Tidsjobbene: kunne ikke spørre etter låsen:', feil.message);
        lukk();
    }
}

/** Kalles ved oppstart, etter delt.start(). Venter på første forsøk, så jobbene som kjører kort etter oppstart, vet svaret. */
async function start() {
    if (!flere() || timer) return;
    if (!process.env.REDIS_URL) {
        console.error(`Appen kjører i ${prosesser()} prosesser uten REDIS_URL: live, chatten, notestativet og intercomen virker ikke på tvers av dem. Sett REDIS_URL (DEPLOY.md, «Flere prosesser med Redis»), eller sett Prosesser til 1 i Nodedash.`);
    }
    await forsok();
    timer = setInterval(() => { forsok(); }, Number(process.env.LEDER_SJEKK_MS) || 10000);
    timer.unref();
}

/** Slipper låsen (ved avslutning), så en annen prosess tar over med en gang. */
async function stopp() {
    if (timer) clearInterval(timer);
    timer = null;
    if (tilkobling && leder) {
        try { await tilkobling.query('SELECT RELEASE_LOCK(?)', [navn()]); } catch { /* lukkes uansett */ }
    }
    if (tilkobling) {
        try { await tilkobling.end(); } catch { /* allerede lukket */ }
    }
    tilkobling = null;
    leder = false;
}

module.exports = { erLeder, start, stopp };

const bcrypt = require('bcryptjs');
const { pool } = require('../db');

/**
 * Sørger for at det finnes en master-admin-rad for env-oppsettet, uten å
 * overskrive en rad som er opprettet/endret manuelt i etterkant (f.eks. via
 * SQL, eller hvis passordet er byttet gjennom appen selv).
 */
async function sikreBootstrap({ epost, passord, passordHash, navn }) {
    if (!epost) return;
    // Normaliseres her fordi innloggingsskjemaet gjør det samme med det som
    // tastes inn. Ble e-posten lagret med stor forbokstav fra .env, ville de
    // to aldri møttes på en case-sensitiv kollasjon — og master-admin har
    // ingen over seg som kan rydde opp i det.
    epost = String(epost).trim().toLowerCase();

    const [rader] = await pool.query('SELECT id FROM master_admins WHERE LOWER(epost) = ?', [epost]);
    if (rader.length > 0) return; // kontoen finnes — passordet i .env trengs ikke lenger

    // Ingen konto ennå, og heller ikke noe passord å opprette den med. Dette
    // er verdt en tydelig advarsel: uten master-admin kommer man ikke inn på
    // /master og kan ikke opprette organisasjoner i det hele tatt.
    if (!passord && !passordHash) {
        console.warn(
            `\nADVARSEL: Det finnes ingen master-admin med e-posten ${epost}, og MASTER_ADMIN_PASSORD er ikke satt.\n` +
                'Uten en master-admin kommer du ikke inn på /master. Sett MASTER_ADMIN_PASSORD i .env og start på\n' +
                'nytt — når kontoen er opprettet, kan du fjerne passordlinjen igjen.\n'
        );
        return;
    }

    const hash = passordHash || bcrypt.hashSync(passord, 10);
    await pool.query('INSERT INTO master_admins (epost, passord_hash, navn) VALUES (?, ?, ?)', [epost, hash, navn]);
    console.log(`Master-admin opprettet for ${epost}. Du kan nå fjerne MASTER_ADMIN_PASSORD fra .env.`);
}

async function finnVedEpost(epost) {
    // LOWER() på begge sider: eldre installasjoner kan ha e-posten lagret
    // med store bokstaver fra en tidligere .env.
    const [rader] = await pool.query('SELECT * FROM master_admins WHERE LOWER(epost) = LOWER(?)', [
        String(epost || '').trim(),
    ]);
    return rader[0] || null;
}

/**
 * Samme gjettingssperre som for tenant-brukere. Master-admin kan IKKE
 * deaktiveres automatisk — da ville en angriper kunne låse eieren ute av
 * hele installasjonen ved å gjette feil med vilje. Kontoen blir i stedet
 * stående på gjentatte, økende utestengelser.
 */
async function registrerFeiletInnlogging(id, tilstand) {
    await pool.query('UPDATE master_admins SET feilede_innlogginger = ?, laast_ute_til = ? WHERE id = ?', [
        tilstand.antall,
        tilstand.laastUteTil,
        id,
    ]);
}

async function nullstillFeiledeInnlogginger(id) {
    await pool.query('UPDATE master_admins SET feilede_innlogginger = 0, laast_ute_til = NULL WHERE id = ?', [id]);
}

async function finnVedId(id) {
    const [rader] = await pool.query('SELECT * FROM master_admins WHERE id = ?', [id]);
    return rader[0] || null;
}

// ---------- Tofaktor ----------

// Aktiv tofaktor må slås av gjennom den passordbeskyttede ruten først.
// Betingelsen i UPDATE beskytter også mot samtidige oppsettsforespørsler.
async function settTotpHemmelighet(id, kryptertHemmelighet) {
    const [resultat] = await pool.query('UPDATE master_admins SET totp_hemmelighet = ?, totp_aktivert = FALSE WHERE id = ? AND totp_aktivert = FALSE', [
        kryptertHemmelighet,
        id,
    ]);
    return resultat.affectedRows > 0;
}

async function aktiverTotp(id, reservekoderHash) {
    await pool.query('UPDATE master_admins SET totp_aktivert = TRUE, totp_reservekoder = ? WHERE id = ?', [
        reservekoderHash,
        id,
    ]);
}

async function slaAvTotp(id) {
    await pool.query(
        'UPDATE master_admins SET totp_aktivert = FALSE, totp_hemmelighet = NULL, totp_reservekoder = NULL WHERE id = ?',
        [id]
    );
}

async function settReservekoder(id, reservekoderHash) {
    await pool.query('UPDATE master_admins SET totp_reservekoder = ? WHERE id = ?', [reservekoderHash || null, id]);
}

/** Super-adminens eget språkvalg. Kolonnen fantes fra før, men ble aldri lest. */
async function settSprak(id, sprak) {
    await pool.query('UPDATE master_admins SET sprak = ? WHERE id = ?', [sprak, id]);
}

module.exports = {
    settSprak,
    sikreBootstrap,
    finnVedEpost,
    finnVedId,
    registrerFeiletInnlogging,
    nullstillFeiledeInnlogginger,
    settTotpHemmelighet,
    aktiverTotp,
    slaAvTotp,
    settReservekoder,
};

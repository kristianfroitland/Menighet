#!/usr/bin/env node
/**
 * Feilsøking og gjenoppretting av master-admin-kontoen.
 *
 * Master-admin har ingen over seg som kan låse opp eller sette nytt passord —
 * det finnes ingen «glemt passord» for den kontoen. Blir man stengt ute, er
 * dette veien inn igjen. Kjøres på serveren, der .env og databasen ligger:
 *
 *   node scripts/master-admin.js status
 *   node scripts/master-admin.js las-opp
 *   node scripts/master-admin.js nytt-passord "et langt passord"
 *   node scripts/master-admin.js tofaktor-av
 *
 * Krever tilgang til serveren, altså samme tilgang som å redigere databasen
 * direkte. Det er derfor ikke et endepunkt i appen.
 */
require('dotenv').config();
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');
const { config } = require('../src/config');

const MIN_LENGDE = 12;

function skrivBruk() {
    console.log(`
Bruk:
  node scripts/master-admin.js status
      Viser kontoene, om de er sperret, og om tofaktor er på.

  node scripts/master-admin.js las-opp [e-post]
      Nullstiller feilteller og opphever midlertidig sperre.

  node scripts/master-admin.js nytt-passord "<passord>" [e-post]
      Setter et nytt passord (minst ${MIN_LENGDE} tegn) og låser opp.

  node scripts/master-admin.js tofaktor-av [e-post]
      Slår av tofaktor. Bruk hvis telefonen og reservekodene er borte.

Uten e-post brukes MASTER_ADMIN_EPOST fra .env.
`);
}

async function hentKonto(epost) {
    // Case-insensitivt oppslag: e-posten i databasen ble lagret slik den sto
    // i .env, mens innloggingsskjemaet gjør den om til små bokstaver. Med en
    // case-sensitiv kollasjon ville de to ikke møttes.
    const [rader] = await pool.query('SELECT * FROM master_admins WHERE LOWER(epost) = LOWER(?)', [epost]);
    return rader[0] || null;
}

async function status() {
    const [rader] = await pool.query(
        'SELECT id, epost, navn, totp_aktivert, feilede_innlogginger, laast_ute_til, opprettet FROM master_admins ORDER BY id'
    );
    if (rader.length === 0) {
        console.log('\nDet finnes INGEN master-admin i databasen.');
        console.log('Sett MASTER_ADMIN_EPOST og MASTER_ADMIN_PASSORD i .env og start appen på nytt —');
        console.log('da opprettes kontoen ved oppstart.\n');
        return;
    }
    console.log('');
    for (const r of rader) {
        const naa = new Date();
        const sperret = r.laast_ute_til && new Date(r.laast_ute_til) > naa;
        console.log(`  #${r.id}  ${r.epost}`);
        console.log(`      navn:              ${r.navn || '(ikke satt)'}`);
        console.log(`      tofaktor:          ${r.totp_aktivert ? 'PÅ' : 'av'}`);
        console.log(`      feilede forsøk:    ${r.feilede_innlogginger || 0}`);
        console.log(`      sperret nå:        ${sperret ? 'JA — til ' + r.laast_ute_til : 'nei'}`);
        console.log('');
    }
    const iEnv = (config.masterAdmin.epost || '').toLowerCase();
    if (iEnv && !rader.some((r) => (r.epost || '').toLowerCase() === iEnv)) {
        console.log(`  MERK: MASTER_ADMIN_EPOST i .env er "${config.masterAdmin.epost}",`);
        console.log('  men ingen konto i databasen har den e-posten. Du logger inn med');
        console.log('  e-posten som står over, ikke den i .env.\n');
    }
}

async function lasOpp(epost) {
    const konto = await hentKonto(epost);
    if (!konto) return console.log(`Fant ingen master-admin med e-posten ${epost}.`);
    await pool.query('UPDATE master_admins SET feilede_innlogginger = 0, laast_ute_til = NULL WHERE id = ?', [konto.id]);
    console.log(`Låst opp ${konto.epost}. Du kan logge inn med en gang.`);
}

async function nyttPassord(epost, passord) {
    if (!passord || passord.length < MIN_LENGDE) {
        return console.log(`Passordet må være minst ${MIN_LENGDE} tegn.`);
    }
    const konto = await hentKonto(epost);
    if (!konto) return console.log(`Fant ingen master-admin med e-posten ${epost}.`);
    await pool.query(
        'UPDATE master_admins SET passord_hash = ?, feilede_innlogginger = 0, laast_ute_til = NULL WHERE id = ?',
        [bcrypt.hashSync(passord, 10), konto.id]
    );
    console.log(`Nytt passord satt for ${konto.epost}, og kontoen er låst opp.`);
    console.log('Fjern passordet fra kommandohistorikken din: history -d $(history 1)');
}

async function tofaktorAv(epost) {
    const konto = await hentKonto(epost);
    if (!konto) return console.log(`Fant ingen master-admin med e-posten ${epost}.`);
    await pool.query(
        'UPDATE master_admins SET totp_aktivert = FALSE, totp_hemmelighet = NULL, totp_reservekoder = NULL WHERE id = ?',
        [konto.id]
    );
    console.log(`Tofaktor er slått av for ${konto.epost}. Sett det opp på nytt under /master/tofaktor.`);
}

(async () => {
    const [kommando, ...rest] = process.argv.slice(2);
    try {
        if (kommando === 'status') {
            await status();
        } else if (kommando === 'las-opp') {
            await lasOpp(rest[0] || config.masterAdmin.epost);
        } else if (kommando === 'nytt-passord') {
            await nyttPassord(rest[1] || config.masterAdmin.epost, rest[0]);
        } else if (kommando === 'tofaktor-av') {
            await tofaktorAv(rest[0] || config.masterAdmin.epost);
        } else {
            skrivBruk();
        }
    } catch (feil) {
        console.error('Feil:', feil.message);
        process.exitCode = 1;
    } finally {
        await pool.end();
    }
})();

#!/usr/bin/env node
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

const MIGRASJONS_MAPPE = path.join(__dirname, '..', 'migrations');

async function main() {
    const tilkobling = await mysql.createConnection({
        host: process.env.DB_HOST || '127.0.0.1',
        port: parseInt(process.env.DB_PORT || '3306', 10),
        user: process.env.DB_BRUKER,
        password: process.env.DB_PASSORD,
        database: process.env.DB_NAVN,
        multipleStatements: true,
    });

    await tilkobling.query(`
        CREATE TABLE IF NOT EXISTS _migrations (
            filename VARCHAR(255) PRIMARY KEY,
            applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB
    `);

    const [anvendte] = await tilkobling.query('SELECT filename FROM _migrations');
    const anvendteNavn = new Set(anvendte.map((r) => r.filename));

    const filer = fs
        .readdirSync(MIGRASJONS_MAPPE)
        .filter((f) => f.endsWith('.sql'))
        .sort();

    let antallKjort = 0;
    for (const fil of filer) {
        if (anvendteNavn.has(fil)) continue;

        const sql = fs.readFileSync(path.join(MIGRASJONS_MAPPE, fil), 'utf8');
        console.log(`Kjører migrering: ${fil}`);

        // MERK: her er det bevisst INGEN transaksjon. MySQL/MariaDB committer
        // implisitt ved hver DDL-setning (CREATE TABLE, ALTER TABLE), så en
        // transaksjon rundt en skjemaendring gir bare falsk trygghet: feiler
        // setning nr. 3, er 1 og 2 allerede permanent lagret, og rollback()
        // gjør ingenting. Derfor er alle migreringene skrevet idempotent
        // (IF NOT EXISTS / INSERT IGNORE) i stedet — da er det trygt å bare
        // kjøre kommandoen på nytt etter at årsaken til feilen er rettet.
        try {
            await tilkobling.query(sql);
            await tilkobling.query('INSERT INTO _migrations (filename) VALUES (?)', [fil]);
            antallKjort++;
        } catch (feil) {
            console.error(`\nMigrering feilet: ${fil}`);
            console.error(`  ${feil.message}\n`);
            console.error('Skjemaendringer kan ikke rulles tilbake automatisk, så deler av denne');
            console.error('migreringen kan allerede være utført. Migreringene tåler å kjøres på');
            console.error('nytt — rett årsaken over og kjør "npm run migrate" igjen.\n');
            await tilkobling.end();
            process.exit(1);
        }
    }

    if (antallKjort === 0) {
        console.log('Ingen nye migreringer å kjøre — databasen er oppdatert.');
    } else {
        console.log(`Ferdig — ${antallKjort} migrering(er) kjørt.`);
    }

    await tilkobling.end();
}

main().catch((feil) => {
    console.error('Uventet feil under migrering:', feil);
    process.exit(1);
});

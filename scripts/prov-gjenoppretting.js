#!/usr/bin/env node
/**
 * Prøvegjenoppretting (v1.61): leser en databasedump inn i en NY, midlertidig database,
 * sjekker at den er hel, og sletter kopien igjen. Ingen annen database røres.
 *
 *   npm run prov-gjenoppretting -- <dump.sql.gz> [--database <navn>] [--uploads <mappe>] [--lagre <ut.sql.gz>] [--behold]
 *
 * --lagre skriver vår database alene, sjekket og uten USE, til en ny fil — den kan leses inn
 * under Databaser → Importer i Nodedash. Nodedash' import fjerner selv USE-linjene, men ikke
 * de ANDRE databasene i den nattlige backupen; de ville havnet i samme database som vår.
 *
 * Tar begge formene Nodedash lager:
 *  - den nattlige backupen, `databases/mariadb.sql.gz`: ALLE databasene i stacken
 *    (`--all-databases`) — velg vår med --database;
 *  - «Last ned» under Databaser: én database (`--databases <navn>`).
 * Begge har `CREATE DATABASE` og `USE \`navn\`` foran tabellene. Leses en slik fil rett
 * inn med `mysql tom_database < dump.sql`, bytter den selv til `navn` — på serveren
 * betyr det over den LEVENDE databasen, tabell for tabell (DROP TABLE IF EXISTS). Den
 * gamle oppskriften i GJENOPPRETTING.md gjorde nettopp det. Derfor dette skriptet:
 *  1) bare seksjonen for den valgte databasen tas med;
 *  2) USE / CREATE DATABASE hoppes over, og bare setningene en dump av våre tabeller
 *     består av slippes gjennom (en hviteliste). Alt annet — en annen database,
 *     brukere, rettigheter, rutiner — stopper innlesingen FØR noe er kjørt;
 *  3) kopien får et navn skriptet lager selv (`test_gjenoppretting_<tid>_<tilfeldig>`),
 *     opprettes uten IF NOT EXISTS (finnes den, stopper det), og slettes til slutt bare
 *     hvis navnet har nettopp det mønsteret.
 * `test_`-prefikset er fordi MariaDB som standard lar alle brukere lage databaser med det
 * navnet (rettigheten til PUBLIC), så appens egen bruker trenger ingen nye rettigheter.
 *
 * Laget for din egen maskin, mot databasetjeneren i .env. Starter aldri appen: mot en
 * kopi av produksjonen ville bakgrunnsjobbene sendt påminnelser til ekte personer.
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const stream = require('stream');
const crypto = require('crypto');
const { StringDecoder } = require('string_decoder');
const { spawnSync } = require('child_process');
const mysql = require('mysql2/promise');

const SYSTEMDATABASER = new Set(['mysql', 'information_schema', 'performance_schema', 'sys']);
const KOPINAVN = /^test_gjenoppretting_\d{8}_\d{6}_[0-9a-f]{6}$/;
const MIGRERINGER = path.join(__dirname, '..', 'migrations');

const NAVN = '`((?:[^`]|``)+)`';
const GJELDENDE_DB = new RegExp(`^-- Current Database: ${NAVN}\\s*$`);
const USE = new RegExp(`^USE ${NAVN};\\s*$`, 'i');
const CREATE_DB = /^CREATE (DATABASE|SCHEMA)\b/i;
// Første linje i nyere dumper: et merke til mariadb-klienten, ingen setning (uten «;»).
const SANDKASSE = /^\/\*M?!999999\\- enable the sandbox mode \*\/\s*$/;

class GjenopprettingsFeil extends Error {}

function lagKopinavn(tid = new Date()) {
    const p = (n) => String(n).padStart(2, '0');
    const stempel = `${tid.getFullYear()}${p(tid.getMonth() + 1)}${p(tid.getDate())}_${p(tid.getHours())}${p(tid.getMinutes())}${p(tid.getSeconds())}`;
    return `test_gjenoppretting_${stempel}_${crypto.randomBytes(3).toString('hex')}`;
}

const navnFra = (raa) => raa.replace(/``/g, '`');

/** Linjene i fila, én om gangen — pakket ut først hvis den er gzip (ser på innholdet, ikke navnet). */
async function* linjer(fil) {
    const hode = Buffer.alloc(2);
    const fd = fs.openSync(fil, 'r');
    fs.readSync(fd, hode, 0, 2, 0);
    fs.closeSync(fd);
    const kilde = fs.createReadStream(fil);
    // pipeline sender en lesefeil videre, så løkka under kaster i stedet for å henge.
    const inn = hode[0] === 0x1f && hode[1] === 0x8b ? stream.pipeline(kilde, zlib.createGunzip(), () => {}) : kilde;
    const dekoder = new StringDecoder('utf8');
    let rest = '';
    for await (const bit of inn) {
        rest += dekoder.write(bit);
        let start = 0;
        let i;
        while ((i = rest.indexOf('\n', start)) !== -1) {
            yield rest.slice(start, rest[i - 1] === '\r' ? i - 1 : i);
            start = i + 1;
        }
        rest = rest.slice(start);
    }
    rest += dekoder.end();
    if (rest) yield rest;
}

/** Databasene dumpen inneholder, i rekkefølge (uten systemdatabasene). */
async function finnDatabaser(fil) {
    const funnet = [];
    for await (const linje of linjer(fil)) {
        const m = GJELDENDE_DB.exec(linje) || USE.exec(linje);
        if (m) {
            const navn = navnFra(m[1]);
            if (!SYSTEMDATABASER.has(navn) && !funnet.includes(navn)) funnet.push(navn);
        }
    }
    return funnet;
}

/**
 * Hvitelisten: setningene mariadb-dump lager for tabellene i ÉN database. Kjørbare
 * kommentarer (/*!40101 … *\/, /*M!100616 … *\/) kjøres av tjeneren, så det er innholdet
 * deres som vurderes. Svarer med grunnen til at en setning avvises, eller null.
 */
function avvisning(sql) {
    const ren = sql.replace(/\/\*M?!\d*\s?/g, '').replace(/\*\//g, '').trim();
    const tillatt =
        /^SET\s/i.test(ren) && !/^SET\s+(PASSWORD|ROLE|DEFAULT\s+ROLE|GLOBAL|@@GLOBAL|PERSIST)\b/i.test(ren) ||
        /^DROP\s+TABLE\s+IF\s+EXISTS\s+`/i.test(ren) ||
        /^CREATE\s+TABLE\s+`/i.test(ren) ||
        /^INSERT\s+INTO\s+`/i.test(ren) ||
        /^LOCK\s+TABLES\s+`/i.test(ren) ||
        /^UNLOCK\s+TABLES\s*;$/i.test(ren) ||
        /^ALTER\s+TABLE\s+`(?:[^`]|``)+`\s+(DISABLE|ENABLE)\s+KEYS\s*;$/i.test(ren) ||
        /^COMMIT\s*;$/i.test(ren) ||
        ren === ';';
    if (!tillatt) return 'ukjent setning';
    // `annen_database`.`tabell`. I en INSERT ses bare på tabellnavnet — dataene etter kan
    // inneholde hva som helst av tekst.
    const annenDb = /^INSERT\s/i.test(ren) ? /^INSERT\s+INTO\s+`(?:[^`]|``)+`\s*\./i : /`(?:[^`]|``)+`\s*\.\s*`/;
    if (annenDb.test(ren)) return 'peker på en annen database';
    return null;
}

/**
 * Setningene for `database` (og hodet før første database), som tekst. `database` null =
 * fila har ingen USE (en dump av én database uten --databases), og alt tas med.
 */
async function* setninger(fil, database) {
    let gjeldende = null;
    let buffer = [];
    let linjenr = 0;
    let startlinje = 0;
    for await (const linje of linjer(fil)) {
        linjenr++;
        let m;
        if (buffer.length === 0) {
            if ((m = GJELDENDE_DB.exec(linje)) || (m = USE.exec(linje))) {
                gjeldende = navnFra(m[1]);
                continue;
            }
            if (linje.trim() === '' || linje.startsWith('--') || SANDKASSE.test(linje)) continue;
            if (CREATE_DB.test(linje) && /;\s*$/.test(linje)) continue;
            startlinje = linjenr;
        }
        if (gjeldende !== null && gjeldende !== database) continue;
        buffer.push(linje);
        if (/;\s*$/.test(linje)) {
            yield { sql: buffer.join('\n'), linje: startlinje };
            buffer = [];
        }
    }
    if (buffer.length) throw new GjenopprettingsFeil(`Dumpen slutter midt i en setning (linje ${startlinje}) — er fila avkuttet?`);
}

/**
 * De sjekkede setningene for `database`, uten USE, som en ny .sql.gz. Skriver aldri over en fil
 * som finnes (`wx`), og sletter ved feil bare en fil den selv har laget.
 */
async function skrivSeksjon(fil, database, ut) {
    const skriver = fs.createWriteStream(ut, { flags: 'wx' });
    let laget = false;
    skriver.once('open', () => {
        laget = true;
    });
    async function* tekst() {
        for await (const s of setninger(fil, database)) {
            if (avvisning(s.sql)) throw new GjenopprettingsFeil(`Stoppet: linje ${s.linje}`);
            yield s.sql + '\n';
        }
    }
    try {
        // pipeline tar både mottrykk og feil fra alle tre leddene — en feil midt i blir ikke hengende.
        await stream.promises.pipeline(stream.Readable.from(tekst()), zlib.createGzip(), skriver);
    } catch (feil) {
        if (laget) fs.rmSync(ut, { force: true });
        throw feil;
    }
}

function tilkoblingsvalg(database) {
    return {
        host: process.env.DB_HOST || '127.0.0.1',
        port: parseInt(process.env.DB_PORT || '3306', 10),
        user: process.env.DB_BRUKER,
        password: process.env.DB_PASSORD,
        database,
        charset: 'utf8mb4',
        dateStrings: true,
    };
}

async function slettKopi(tilkobling, navn) {
    // Vernet står utenfor spørringen: bare et navn dette skriptet har laget kan slettes.
    if (!KOPINAVN.test(navn)) throw new GjenopprettingsFeil(`Nekter å slette «${navn}» — ikke en kopi laget av dette skriptet`);
    await tilkobling.query(`DROP DATABASE \`${navn}\``);
}

/** Tall og sjekker for den innleste kopien. */
async function undersok(db) {
    const [tabellrader] = await db.query(
        `SELECT table_name AS navn FROM information_schema.tables
          WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE' ORDER BY table_name`
    );
    const tabeller = [];
    for (const { navn } of tabellrader) {
        const [[r]] = await db.query(`SELECT COUNT(*) AS n FROM \`${navn.replace(/`/g, '``')}\``);
        tabeller.push({ navn, rader: Number(r.n) });
    }
    const har = (t) => tabeller.some((x) => x.navn === t);

    const filer = fs.readdirSync(MIGRERINGER).filter((f) => f.endsWith('.sql')).sort();
    let kjorte = [];
    if (har('_migrations')) {
        const [r] = await db.query('SELECT filename FROM _migrations');
        kjorte = r.map((x) => x.filename);
    }
    const migreringer = {
        kjort: kjorte.length,
        mangler: filer.filter((f) => !kjorte.includes(f)),
        ukjente: kjorte.filter((f) => !filer.includes(f)).sort(),
    };

    const tall = async (sql) => {
        try {
            const [[r]] = await db.query(sql);
            return r;
        } catch {
            return null;
        }
    };
    const org = await tall('SELECT COUNT(*) AS n FROM tenants WHERE demo_utloper IS NULL');
    const pers = await tall("SELECT COUNT(*) AS n FROM users WHERE status = 'active'");
    const mote = await tall('SELECT COUNT(*) AS n, MAX(dato) AS siste FROM meetings');
    const sist = await tall('SELECT MAX(opprettet) AS t FROM aktivitetslogg');

    // Norske tegn: «æøå» skal finnes, og ingen dobbeltkodede («Ã¦», «Ã¸», «Ã¥»). Dobbeltkoding
    // er feilen som oppstår når en dump leses inn med feil tegnsett, og den ser ut som gyldig tekst.
    let tegn = null;
    for (const [tabell, kolonne] of [['users', 'navn'], ['meetings', 'tittel'], ['staffing_roles', 'navn'], ['sanger', 'tittel']]) {
        if (!har(tabell)) continue;
        const r = await tall(
            `SELECT SUM(${kolonne} REGEXP '[æøåÆØÅ]') AS norske,
                    SUM(${kolonne} LIKE '%Ã¦%' OR ${kolonne} LIKE '%Ã¸%' OR ${kolonne} LIKE '%Ã¥%'
                        OR ${kolonne} LIKE '%Ã†%' OR ${kolonne} LIKE '%Ã˜%' OR ${kolonne} LIKE '%Ã…%') AS dobbelt
               FROM ${tabell}`
        );
        if (!r) continue;
        tegn = tegn || { norske: 0, dobbelt: 0 };
        tegn.norske += Number(r.norske) || 0;
        tegn.dobbelt += Number(r.dobbelt) || 0;
    }

    return {
        tabeller,
        migreringer,
        organisasjoner: org ? Number(org.n) : null,
        aktivePersoner: pers ? Number(pers.n) : null,
        moter: mote ? Number(mote.n) : null,
        sisteMote: mote ? mote.siste : null,
        sisteAktivitet: sist ? sist.t : null,
        norskeNavn: tegn ? tegn.norske : null,
        dobbeltkodet: tegn ? tegn.dobbelt : null,
    };
}

/**
 * Hele prøven. Kaster GjenopprettingsFeil for feil i dumpen eller valgene; svarer ellers
 * med { kopi, database, setninger, rapport, ok, slettet }.
 */
async function provGjenoppretting({ fil, database = null, behold = false, kopinavn = lagKopinavn(), etterInnlesing = null, lagre = null }) {
    if (!fil || !fs.existsSync(fil)) throw new GjenopprettingsFeil(`Fant ikke fila: ${fil}`);
    if (!KOPINAVN.test(kopinavn)) throw new GjenopprettingsFeil(`Ugyldig navn på kopien: ${kopinavn}`);
    if (lagre && (fs.existsSync(lagre) || path.resolve(lagre) === path.resolve(fil))) {
        throw new GjenopprettingsFeil(`Fila finnes fra før — velg et nytt navn: ${lagre}`);
    }

    const databaser = await finnDatabaser(fil);
    if (database !== null && !databaser.includes(database)) {
        throw new GjenopprettingsFeil(
            databaser.length
                ? `Databasen «${database}» finnes ikke i dumpen. Den har: ${databaser.join(', ')}`
                : `Dumpen har ingen USE-linjer — kjør uten --database`
        );
    }
    if (database === null && databaser.length > 1) {
        throw new GjenopprettingsFeil(`Dumpen har flere databaser — velg én med --database: ${databaser.join(', ')}`);
    }
    if (database === null && databaser.length === 1) database = databaser[0];

    // Hele seksjonen sjekkes mot hvitelisten FØR noe kjøres.
    let antall = 0;
    for await (const s of setninger(fil, database)) {
        const grunn = avvisning(s.sql);
        if (grunn) {
            throw new GjenopprettingsFeil(`Stoppet før innlesing: linje ${s.linje} (${grunn}): ${s.sql.slice(0, 120).replace(/\s+/g, ' ')}`);
        }
        antall++;
    }
    if (antall === 0) throw new GjenopprettingsFeil('Fant ingen setninger å lese inn');

    const tjener = await mysql.createConnection(tilkoblingsvalg(undefined));
    let opprettet = false;
    let db = null;
    try {
        try {
            await tjener.query(`CREATE DATABASE \`${kopinavn}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci`);
        } catch (feil) {
            if (feil.code === 'ER_DBACCESS_DENIED_ERROR') {
                throw new GjenopprettingsFeil(
                    `Brukeren i .env får ikke lage databasen «${kopinavn}». MariaDB lar vanligvis alle lage test_*-databaser; ` +
                        `er den rettigheten fjernet, kjør som root: GRANT ALL ON \`test\\_%\`.* TO '<bruker>'@'localhost';`
                );
            }
            throw feil;
        }
        opprettet = true;
        db = await mysql.createConnection(tilkoblingsvalg(kopinavn));
        let kjort = 0;
        for await (const s of setninger(fil, database)) {
            // Sjekket over, men fila kan ha endret seg siden — sjekk hver setning igjen.
            const grunn = avvisning(s.sql);
            if (grunn) throw new GjenopprettingsFeil(`Stoppet: linje ${s.linje} (${grunn})`);
            try {
                await db.query(s.sql);
            } catch (feil) {
                throw new GjenopprettingsFeil(`Feil på linje ${s.linje}: ${feil.message}`);
            }
            kjort++;
        }
        const rapport = await undersok(db);
        if (etterInnlesing) await etterInnlesing(kopinavn, rapport);
        const ok = rapport.tabeller.length > 0 && rapport.migreringer.kjort > 0 && !rapport.dobbeltkodet;
        await db.end();
        db = null;
        let slettet = false;
        if (!behold) {
            await slettKopi(tjener, kopinavn);
            slettet = true;
        }
        // Bare en kopi som besto prøven, skrives ut.
        let lagret = null;
        if (lagre && ok) {
            await skrivSeksjon(fil, database, lagre);
            lagret = lagre;
        }
        return { kopi: kopinavn, database, setninger: kjort, rapport, ok, slettet, lagret };
    } catch (feil) {
        if (db) await db.end().catch(() => {});
        if (opprettet && !behold) await slettKopi(tjener, kopinavn).catch(() => {});
        throw feil;
    } finally {
        await tjener.end().catch(() => {});
    }
}

function lesValg(argv) {
    const valg = { fil: null, database: null, uploads: null, lagre: null, behold: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--database') valg.database = argv[++i] || null;
        else if (a === '--uploads') valg.uploads = argv[++i] || null;
        else if (a === '--lagre') valg.lagre = argv[++i] || null;
        else if (a === '--behold') valg.behold = true;
        else if (!valg.fil) valg.fil = a;
        else throw new GjenopprettingsFeil(`Ukjent valg: ${a}`);
    }
    return valg;
}

const format = (n) => (n === null || n === undefined ? '–' : String(n));

async function main() {
    let valg;
    try {
        valg = lesValg(process.argv.slice(2));
    } catch (feil) {
        console.error(feil.message);
        process.exit(2);
    }
    if (!valg.fil) {
        console.log('Bruk: npm run prov-gjenoppretting -- <dump.sql.gz> [--database <navn>] [--uploads <mappe>] [--lagre <ut.sql.gz>] [--behold]');
        process.exit(2);
    }
    const t0 = Date.now();
    let vedleggOk = null;
    try {
        const svar = await provGjenoppretting({
            fil: valg.fil,
            database: valg.database,
            behold: valg.behold,
            lagre: valg.lagre,
            // Vedleggssjekken kjøres mens kopien finnes, med det vanlige skriptet.
            etterInnlesing: valg.uploads
                ? (kopi) => {
                      console.log(`\nVedlegg i ${valg.uploads} mot kopien:`);
                      const r = spawnSync(process.execPath, [path.join(__dirname, 'sjekk-vedlegg.js')], {
                          env: { ...process.env, DB_NAVN: kopi, UPLOADS_MAPPE: path.resolve(valg.uploads) },
                          stdio: 'inherit',
                      });
                      vedleggOk = r.status === 0;
                  }
                : null,
        });
        const r = svar.rapport;
        console.log(`\nLest inn: ${svar.database || '(hele fila)'} → ${svar.kopi}, ${svar.setninger} setninger på ${((Date.now() - t0) / 1000).toFixed(1)} s\n`);
        console.log(`  Tabeller:           ${r.tabeller.length} (${r.tabeller.reduce((s, t) => s + t.rader, 0)} rader)`);
        console.log(`  Organisasjoner:     ${format(r.organisasjoner)} (uten demoer)`);
        console.log(`  Aktive personer:    ${format(r.aktivePersoner)}`);
        console.log(`  Møter:              ${format(r.moter)} (siste ${format(r.sisteMote)})`);
        console.log(`  Siste aktivitet:    ${format(r.sisteAktivitet)}  ← så fersk er kopien`);
        console.log(`  Tekster med æøå:    ${format(r.norskeNavn)}  (navn, møter, roller, sanger)`);
        console.log(`  Dobbeltkodet tekst: ${format(r.dobbeltkodet)}${r.dobbeltkodet ? '  ← FEIL: tegnsettet er ødelagt' : ''}`);
        console.log(`  Migreringer:        ${r.migreringer.kjort} kjørt`);
        if (r.migreringer.mangler.length) {
            console.log(`    ${r.migreringer.mangler.length} nyere enn dumpen (kjøres av «npm run migrate»): ${r.migreringer.mangler.join(', ')}`);
        }
        if (r.migreringer.ukjente.length) {
            console.log(`    ${r.migreringer.ukjente.length} finnes ikke i denne koden (dumpen er nyere): ${r.migreringer.ukjente.join(', ')}`);
        }
        console.log('\n  Rader per tabell:');
        for (const t of r.tabeller) console.log(`    ${t.navn.padEnd(32)} ${t.rader}`);
        console.log(svar.slettet ? `\nKopien er slettet igjen.` : `\nKopien er beholdt: ${svar.kopi}  (slett med: DROP DATABASE \`${svar.kopi}\`;)`);
        if (svar.lagret) console.log(`Klar til import i Nodedash: ${svar.lagret}`);
        else if (valg.lagre) console.log('Ingen fil skrevet — prøven fant feil.');
        const alt = svar.ok && vedleggOk !== false;
        console.log(alt ? '\nPrøven gikk bra.\n' : '\nPrøven fant feil — se over.\n');
        process.exit(alt ? 0 : 1);
    } catch (feil) {
        console.error(`\n${feil instanceof GjenopprettingsFeil ? feil.message : feil.stack || feil}\n`);
        process.exit(1);
    }
}

if (require.main === module) main();

module.exports = { provGjenoppretting, finnDatabaser, avvisning, skrivSeksjon, lagKopinavn, GjenopprettingsFeil, KOPINAVN };

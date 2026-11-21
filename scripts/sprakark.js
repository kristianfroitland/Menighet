/**
 * Språkark (v1.95): tekstene på ett språk som et regneark en med språket som morsmål kan rette i, og rettelsene lest inn igjen.
 *
 *   node scripts/sprakark.js lag <språk> [fil]    lager arket (standard: sprakark-<språk>.csv i mappa over prosjektet)
 *   node scripts/sprakark.js les <språk> <fil>    leser inn kolonnen «Rettelse» der den er fylt ut
 *
 * Arket har appens tekster (locales/<språk>.json) og salgssidens (locales/salg/<språk>.json, bare nb og en), med norsk og
 * engelsk ved siden av, så den som leser, ser hva teksten skal si. CSV med semikolon og BOM, som appens egen eksport
 * (src/eksport.js), så det åpnes riktig i Excel og Numbers, og kan lastes opp i Google Regneark.
 *
 * Innlesingen godtar bare en rettelse som har nøyaktig de samme plassholderne ({n}, {navn} …) som teksten den erstatter, og
 * skriver ut hva den avviste og hvorfor. Den endrer bare språkfila den får beskjed om. Kjør test-oversettelser etterpå.
 */
const fs = require('fs');
const path = require('path');
const { tilCsv } = require('../src/eksport');

const ROT = path.join(__dirname, '..');
const SPRAK = ['nb', 'en', 'sv', 'da', 'de', 'es', 'pl', 'uk'];
const fil = (sprak, salg) => path.join(ROT, 'locales', ...(salg ? ['salg'] : []), `${sprak}.json`);
const les = (p) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null);

// Hvor i appen tekstene står, ut fra det første leddet i nøkkelen. Det som mangler her, står som det er.
const OMRADER = {
    stand: 'Notestativ', notestativ: 'Notestativ', live: 'Live-visning', styring: 'Styring', kontrollrom: 'Kontrollrom', scene: 'Sceneklokke',
    red: 'Redigere et møte', rediger: 'Redigere et møte', mote: 'Møtesiden', moter: 'Møtelista', forside: 'Forsiden', nav: 'Menyen',
    chat: 'Chat', intercom: 'Intercom', motekanal: 'Intercom på et møte', design: 'Design', sang: 'Sangbiblioteket', arr: 'Sangbiblioteket',
    bemanning: 'Bemanning', bytte: 'Bytte av vakt', svar: 'Svar på vakt', matrise: 'Matrisen', ss: 'Søndagsskole', mat: 'Mat',
    besok: 'Besøkstall', pers: 'Personer', persadm: 'Personer', rol: 'Roller', mal: 'Maler', maleradm: 'Maler', serie: 'Faste møter',
    kal: 'Kalenderimport', kalenderadm: 'Kalenderimport', abonner: 'Kalenderlenke', varsel: 'Varsler', varseltekst: 'Varsler',
    epost: 'E-post', innlogging: 'Innlogging', konto: 'Min konto', glemt: 'Glemt passord', inv: 'Invitasjon', invitasjon: 'Invitasjon',
    feilside: 'Feilsider', sok: 'Søk', intg: 'Integrasjoner', companion: 'Stream Deck og OBS', utkast: 'Kjøreplan som utkast',
    ovelse: 'Øvelse', planbilde: 'Toppbilde og logo', prog: 'Programmet', aktivitet: 'Aktivitetslogg', modul: 'Funksjoner',
    innst: 'Innstillinger', oppsett: 'Oppsett', visning: 'Oppsett', mrk: 'Merkevare', merkevare: 'Merkevare', sso: 'SSO', ssoadm: 'SSO',
    url: 'Eget domene', urladm: 'Eget domene', eks: 'Eksport', prov: 'Prøveperiode', prove: 'Prøveperiode', demo: 'Demo',
    mst: 'Master-admin', masteradm: 'Master-admin', ressurs: 'Master-admin', feillogg: 'Master-admin', innboks: 'Master-admin',
    utlevering: 'Master-admin', feilmelding: 'Rapporter en feil', planBoks: 'Redigere et møte', planside: 'Redigere et møte', salg: 'Salgssiden',
};
const omrade = (nokkel) => OMRADER[nokkel.split(/[.:[]/)[nokkel.startsWith('salg:') ? 1 : 0]] || nokkel.split('.')[0];

/** Salgssidens nøstede tekster som flate nøkler (`salg:hero.tittel`, `salg:funksjoner[2].tekst`). */
function flat(obj, forran = '') {
    const ut = {};
    if (typeof obj === 'string') ut[forran] = obj;
    else if (Array.isArray(obj)) obj.forEach((v, i) => Object.assign(ut, flat(v, `${forran}[${i}]`)));
    else if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) Object.assign(ut, flat(v, forran ? `${forran}.${k}` : k));
    return ut;
}
function settFlat(obj, sti, verdi) {
    const deler = sti.match(/[^.[\]]+/g);
    let o = obj;
    for (let i = 0; i < deler.length - 1; i++) o = o[/^\d+$/.test(deler[i]) ? Number(deler[i]) : deler[i]];
    const siste = deler[deler.length - 1];
    o[/^\d+$/.test(siste) ? Number(siste) : siste] = verdi;
}

// Koder i salgssidens tekster, ikke noe som skal oversettes.
const IKKE_TEKST = new Set(['meta.lang', 'meta.ogLocale']);

function tekster(sprak) {
    const app = les(fil(sprak, false)) || {};
    const salg = ['nb', 'en'].includes(sprak) ? flat(les(fil(sprak, true)) || {}) : {};
    const ut = { ...app };
    for (const [k, v] of Object.entries(salg)) if (!IKKE_TEKST.has(k)) ut[`salg:${k}`] = v;
    return ut;
}

const plassholdere = (t) => [...String(t).matchAll(/\{[a-zA-Z]+\}/g)].map((m) => m[0]).sort().join(' ');

function lag(sprak, ut) {
    const nb = tekster('nb');
    const en = tekster('en');
    const dette = tekster(sprak);
    const rader = Object.keys(nb).filter((k) => k in dette).map((k) => ({
        Nøkkel: k, Hvor: omrade(k), Norsk: nb[k], Engelsk: en[k] || '', [`Nå (${sprak})`]: dette[k], Rettelse: '', Kommentar: '',
    }));
    const kolonner = ['Nøkkel', 'Hvor', 'Norsk', 'Engelsk', ...(['nb', 'en'].includes(sprak) ? [] : [`Nå (${sprak})`]), 'Rettelse', 'Kommentar'];
    fs.writeFileSync(ut, tilCsv(rader, kolonner));
    console.log(`Laget ${ut} med ${rader.length} tekster.`);
}

/** CSV fra Excel, Numbers eller Google Regneark: semikolon eller komma, anførselstegn rundt felt med skilletegn i. */
function lesCsv(tekst) {
    tekst = tekst.replace(/^﻿/, '');
    const skille = (tekst.split('\n')[0].match(/;/g) || []).length >= (tekst.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
    const rader = [];
    let rad = [];
    let felt = '';
    let iSitat = false;
    for (let i = 0; i < tekst.length; i++) {
        const c = tekst[i];
        if (iSitat) {
            if (c === '"' && tekst[i + 1] === '"') { felt += '"'; i++; } else if (c === '"') iSitat = false; else felt += c;
        } else if (c === '"') iSitat = true;
        else if (c === skille) { rad.push(felt); felt = ''; } else if (c === '\n' || c === '\r') {
            if (c === '\r' && tekst[i + 1] === '\n') i++;
            rad.push(felt); felt = '';
            if (rad.some((x) => x !== '')) rader.push(rad);
            rad = [];
        } else felt += c;
    }
    rad.push(felt);
    if (rad.some((x) => x !== '')) rader.push(rad);
    const [hode, ...resten] = rader;
    return resten.map((r) => Object.fromEntries(hode.map((h, i) => [h.trim(), r[i] ?? ''])));
}

function lesInn(sprak, kilde) {
    const rader = lesCsv(fs.readFileSync(kilde, 'utf8'));
    const app = les(fil(sprak, false));
    const salg = ['nb', 'en'].includes(sprak) ? les(fil(sprak, true)) : null;
    const salgFlat = salg ? flat(salg) : {};
    let endret = 0;
    const avvist = [];
    for (const r of rader) {
        let ny = String(r.Rettelse || '').trim();
        if (!ny) continue;
        // eksport.felt setter en apostrof foran det som ellers blir en formel i Excel; den skal ikke inn i appen.
        if (/^'[=+\-@]/.test(ny)) ny = ny.slice(1);
        const nokkel = String(r['Nøkkel'] || '').trim();
        const erSalg = nokkel.startsWith('salg:');
        const gammel = erSalg ? salgFlat[nokkel.slice(5)] : app[nokkel];
        if (gammel === undefined) { avvist.push(`${nokkel}: finnes ikke`); continue; }
        if (plassholdere(ny) !== plassholdere(gammel)) {
            avvist.push(`${nokkel}: plassholderne må være de samme (${plassholdere(gammel) || 'ingen'}), fikk ${plassholdere(ny) || 'ingen'}`);
            continue;
        }
        if (ny === gammel) continue;
        if (erSalg) settFlat(salg, nokkel.slice(5), ny); else app[nokkel] = ny;
        endret++;
    }
    fs.writeFileSync(fil(sprak, false), JSON.stringify(app, null, 2) + '\n');
    if (salg) fs.writeFileSync(fil(sprak, true), JSON.stringify(salg, null, 2) + '\n');
    console.log(`Leste inn ${endret} rettelse(r) til ${sprak}.`);
    if (avvist.length) console.log(`Avvist (${avvist.length}):\n  ${avvist.join('\n  ')}`);
    console.log('Kjør npm run test-oversettelser før du committer.');
    return { endret, avvist };
}

if (require.main === module) {
    const [handling, sprak, sti] = process.argv.slice(2);
    if (!['lag', 'les'].includes(handling) || !SPRAK.includes(sprak) || (handling === 'les' && !sti)) {
        console.log('Bruk: node scripts/sprakark.js lag <språk> [fil]  |  node scripts/sprakark.js les <språk> <fil>');
        process.exit(1);
    }
    if (handling === 'lag') lag(sprak, sti || path.join(ROT, '..', `sprakark-${sprak}.csv`));
    else lesInn(sprak, sti);
}

module.exports = { lag, lesInn, lesCsv, flat };

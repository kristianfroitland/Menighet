/**
 * Prøveperioden fra «Bestill en demo» (v1.73, src/proveperiode.js, migrering 072).
 *
 * Hele veien over HTTP med et falskt smtp2go-API: skjemaet (henvendelse + lenke på e-post, grensen per adresse),
 * lenken (`/prov/<token>`: ugyldig, CSRF, passord, organisasjonen lages én gang, innlogget som admin, en konto
 * personen har fra før), linja øverst, eget domene stengt, stengt når tiden er ute, lisens og forlengelse fra /master,
 * påminnelsene 7 dager og 1 dag før, og slettingen 60 dager etter, avgrenset til testens egne id-er (`bare`).
 *
 * Kjøres med: npm run test-prove. Alle adresser er @zz-prv.test, og menighetene heter «Zz Prv …», så adressene
 * begynner med zz-prv-. Ryddingen sletter på det.
 */
require('dotenv').config();
const http = require('http');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');
const { config } = require('../src/config');
const tenantsRepo = require('../src/repos/tenants');
const usersRepo = require('../src/repos/users');
const proveperiode = require('../src/proveperiode');
const vedlegg = require('../src/vedlegg');
const nb = require('../locales/nb.json');
const en = require('../locales/en.json');
const { lagTeller, lagOkt, csrfFra, startServer, lagJussMappe } = require('./testhjelp');

const DOMENE = 'zz-prv.test';
const PREFIKS = 'zz-prv-';
const PASSORD = 'Testpassord123!';
const KONTAKT_TIL = `salg@${DOMENE}`;
/** Testens egne dokumenter (v1.90): serveren får mappa i JUSS_MAPPE. Utkast til testen publiserer dem. */
let jussMappe = null;
const { sjekk, sjekkSant, overskrift, feil, oppsummer } = (() => {
    const t = lagTeller();
    return { sjekk: t.sjekk.bind(t), sjekkSant: t.sjekkSant.bind(t), overskrift: t.overskrift, feil: t.feil, oppsummer: t.oppsummer };
})();

async function ryddBort() {
    const [rader] = await pool.query('SELECT id FROM tenants WHERE slug LIKE ?', [PREFIKS + '%']);
    for (const r of rader) {
        await pool.query('DELETE FROM feillogg WHERE siste_tenant_id = ?', [r.id]);
        await pool.query('DELETE FROM tenants WHERE id = ?', [r.id]);
        if (Number.isInteger(r.id) && r.id > 0) fs.rmSync(path.join(vedlegg.LAGRINGSROT, String(r.id)), { recursive: true, force: true });
    }
    await pool.query('DELETE FROM proveregistreringer WHERE epost LIKE ?', [`%@${DOMENE}`]);
    await pool.query('DELETE FROM henvendelser WHERE epost LIKE ?', [`%@${DOMENE}`]);
    await pool.query('DELETE FROM master_admins WHERE epost LIKE ?', [`%@${DOMENE}`]);
    const [kontoer] = await pool.query('SELECT id FROM kontoer WHERE epost LIKE ?', [`%@${DOMENE}`]);
    await usersRepo.ryddKontoer({ bare: kontoer.map((k) => k.id) });
    return rader.length;
}

async function lagEpostStub() {
    const stub = { meldinger: [] };
    stub.server = http.createServer((req, res) => {
        let kropp = '';
        req.on('data', (d) => { kropp += d; });
        req.on('end', () => {
            res.setHeader('Content-Type', 'application/json');
            stub.meldinger.push(JSON.parse(kropp));
            res.end(JSON.stringify({ data: { succeeded: 1, failed: 0 } }));
        });
    });
    await new Promise((ok) => stub.server.listen(0, '127.0.0.1', ok));
    stub.port = stub.server.address().port;
    return stub;
}

const tilfeldig = () => Math.random().toString(36).slice(2, 8);
const skjema = (felter = {}) => ({ name: 'Pia Prøve', church: `Zz Prv ${tilfeldig()}`, email: `pia-${tilfeldig()}@${DOMENE}`, size: 'Under 25',
    message: 'Vi vil prøve.', elapsed: '9000', token: 'abc.def123.xyz', lang: 'nb', ...felter });
let ipTeller = 0;
// Hvert skjema fra sin egen adresse, så grensene per IP i skjemaet ikke blander seg inn i grensen per e-post.
const sendSkjema = (felter) => lagOkt(BASIS).post('/api/contact', skjema(felter), { headers: { 'X-Forwarded-For': `10.42.${Math.floor(ipTeller / 250)}.${(ipTeller++ % 250) + 1}` } });
const tokenFra = (melding) => ((melding && melding.html_body || '').match(/\/prov\/([a-f0-9]{64})/) || [])[1];
let BASIS = '';

async function kjor(basis, stub, masterEpost) {
    BASIS = basis;
    const tenantMedSlug = async (slug) => (await pool.query('SELECT id, slug, navn, prove_utloper, TIMESTAMPDIFF(HOUR, NOW(), prove_utloper) AS timer, TIMESTAMPDIFF(SECOND, NOW(), prove_utloper) AS sek FROM tenants WHERE slug = ?', [slug]))[0][0] || null;

    // ---------------------------------------------------------------
    overskrift('Skjemaet: henvendelse i innboksen, og en lenke på e-post');
    // ---------------------------------------------------------------
    const epost = `kari-${tilfeldig()}@${DOMENE}`;
    const kirke = `Zz Prv Ålgård ${tilfeldig()}`;
    const for0 = stub.meldinger.length;
    const svar = await sendSkjema({ email: epost, church: kirke, name: 'Kari Prøve' });
    const svarJson = JSON.parse(svar.tekst);
    const [[henvendelse]] = await pool.query('SELECT id, type FROM henvendelser WHERE epost = ?', [epost]);
    const [[reg]] = await pool.query('SELECT token, kirke, brukt, tenant_id, henvendelse_id FROM proveregistreringer WHERE epost = ?', [epost]);
    const melding = stub.meldinger[stub.meldinger.length - 1] || {};
    sjekk('svaret sier at lenken gikk ut, og henvendelsen står i innboksen som før', [svar.status, svarJson.prove, henvendelse && henvendelse.type], [200, true, 'kontakt']);
    sjekk('...én registrering, koblet til henvendelsen, ikke brukt, uten organisasjon', [reg.kirke, reg.brukt, reg.tenant_id, reg.henvendelse_id === henvendelse.id], [kirke, null, null, true]);
    sjekk('...nøyaktig én e-post, til adressen i skjemaet, med lenken og svar til oss',
        [stub.meldinger.length - for0, melding.to, tokenFra(melding) === reg.token, melding.custom_headers, (melding.subject || '').includes(kirke)],
        [1, [epost], true, [{ header: 'Reply-To', value: KONTAKT_TIL }], true]);
    sjekk('...på norsk når skjemaet var det', (melding.subject || '').startsWith(nb['epost.proveEmne'].split('{')[0]), true);

    const flere = `flere-${tilfeldig()}@${DOMENE}`;
    const svarene = [];
    for (let i = 0; i < 4; i++) svarene.push(JSON.parse((await sendSkjema({ email: flere })).tekst).prove);
    sjekk('høyst tre lenker til én adresse i døgnet; den fjerde lagres i innboksen, men sendes ikke',
        [svarene, (await pool.query('SELECT COUNT(*) AS n FROM henvendelser WHERE epost = ?', [flere]))[0][0].n, (await pool.query('SELECT COUNT(*) AS n FROM proveregistreringer WHERE epost = ?', [flere]))[0][0].n],
        [[true, true, true, false], 4, 3]);

    const gammel = `gammel-${tilfeldig()}@${DOMENE}`;
    await sendSkjema({ email: gammel });
    await pool.query('UPDATE proveregistreringer SET opprettet = NOW() - INTERVAL 8 DAY WHERE epost = ?', [gammel]);
    const [[gammelReg]] = await pool.query('SELECT token FROM proveregistreringer WHERE epost = ?', [gammel]);
    const gammelBesok = lagOkt(BASIS);
    const gammelSide = await gammelBesok.hent(`/prov/${gammelReg.token}`);
    await gammelBesok.post(`/prov/${gammelReg.token}`, { csrf: csrfFra((await gammelBesok.hent('/demo')).tekst), passord: PASSORD, passordIgjen: PASSORD });
    sjekk('en lenke eldre enn 7 dager: ugyldig, og lager ingenting', [gammelSide.status, (await pool.query('SELECT tenant_id FROM proveregistreringer WHERE epost = ?', [gammel]))[0][0].tenant_id], [404, null]);

    // ---------------------------------------------------------------
    overskrift('Lenken: siden, CSRF og passordet');
    // ---------------------------------------------------------------
    const besok = lagOkt(basis);
    // Uten registrering samme språkregel som salgssiden (v1.85): norsk når nettleseren vil ha det, ellers engelsk.
    sjekk('ugyldige lenker: 404 med forklaring, på norsk for en norsk nettleser og ellers engelsk', await Promise.all(['0'.repeat(64), 'tull', reg.token.toUpperCase()].map(async (tok) => {
        const r = await besok.hent(`/prov/${tok}`, { headers: { 'Accept-Language': 'nb-NO,nb;q=0.9' } });
        const e = await lagOkt(basis).hent(`/prov/${tok}`, { headers: { 'Accept-Language': 'de-DE,de;q=0.9' } });
        return [r.status, r.tekst.includes(nb['prov.ugyldig']), e.tekst.includes(en['prov.ugyldig'])];
    })), [[404, true, true], [404, true, true], [404, true, true]]);
    const side = await besok.hent(`/prov/${reg.token}`);
    sjekk('gyldig lenke: siden med menigheten og passordfeltene', [side.status, side.tekst.includes(kirke), side.tekst.includes('name="passordIgjen"')], [200, true, true]);
    const csrf = csrfFra(side.tekst);
    // Besøksstatistikken (v1.102) teller bare nettlesere, så forsøkene herfra sier at de er en. Radene ryddes på id under.
    const nettleser = { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 zz-prv' } };
    const besokFra = (await pool.query('SELECT COALESCE(MAX(id), 0) AS id FROM nettsted_besok'))[0][0].id;
    await besok.post(`/prov/${reg.token}`, { passord: PASSORD, passordIgjen: PASSORD }, nettleser);
    const kort = await besok.post(`/prov/${reg.token}`, { csrf, passord: 'kort', passordIgjen: 'kort' }, nettleser);
    const ulike = await besok.post(`/prov/${reg.token}`, { csrf, passord: PASSORD, passordIgjen: PASSORD + 'x' }, nettleser);
    sjekk('uten CSRF, for kort eller ulike passord: ingen organisasjon, lenken står',
        [kort.tekst.includes(nb['prov.feilPassord'].replace('{n}', '8')), ulike.tekst.includes(nb['prov.feilPassord'].replace('{n}', '8')), (await pool.query('SELECT brukt, tenant_id FROM proveregistreringer WHERE token = ?', [reg.token]))[0][0]],
        [true, true, { brukt: null, tenant_id: null }]);

    // ---------------------------------------------------------------
    overskrift('Lenken brukes: organisasjonen, admin og innlogget');
    // ---------------------------------------------------------------
    // To samtidige med gyldig CSRF (samme økt): nøyaktig én lager organisasjonen.
    const samtidige = await Promise.all([1, 2, 3].map(() => besok.post(`/prov/${reg.token}`, { csrf, passord: PASSORD, passordIgjen: PASSORD }, nettleser)));
    const startet = samtidige.find((r) => r.status === 302) || samtidige[0];
    const slug = proveperiode.lagSlug(kirke);
    const org = await tenantMedSlug(slug);
    sjekk('adressen er laget av navnet (æøå skrevet om), og den nye admin er sendt dit', [/^zz-prv-algard-[a-z0-9]+$/.test(slug), startet.status, startet.sted], [true, 302, `/t/${slug}/admin`]);
    sjekk('...med navnet på menigheten og 30 dager', [org && org.navn, org && org.timer >= 30 * 24 - 2 && org.timer <= 30 * 24], [kirke, true]);
    const [[admin]] = await pool.query('SELECT u.rolle, u.status, k.bekreftet FROM users u JOIN kontoer k ON k.id = u.konto_id WHERE u.tenant_id = ? AND u.epost = ?', [org.id, epost]);
    sjekk('...personen er admin, aktiv, med et bekreftet passord (lenken gikk bare på e-post)', admin, { rolle: 'admin', status: 'active', bekreftet: 1 });
    const adminside = await besok.hent(`/t/${slug}/admin`);
    sjekk('...og innlogget, med linja om prøveperioden øverst', [adminside.status, adminside.tekst.includes(nb['prove.linje'].split('{')[0]), adminside.tekst.includes(`mailto:${KONTAKT_TIL}`)], [200, true, true]);
    sjekk('...standardrollene er lagt inn', (await pool.query('SELECT COUNT(*) AS n FROM staffing_roles WHERE tenant_id = ?', [org.id]))[0][0].n > 0, true);
    const brukt = await lagOkt(basis).hent(`/prov/${reg.token}`);
    sjekk('lenken igjen: «allerede startet», med innloggingen, og fortsatt bare én organisasjon',
        [brukt.status, brukt.tekst.includes(nb['prov.brukt']), brukt.tekst.includes(`/t/${slug}/logg-inn`), (await pool.query('SELECT COUNT(*) AS n FROM tenants WHERE navn = ?', [kirke]))[0][0].n],
        [200, true, true, 1]);
    // De andre får «allerede startet» eller «ugyldig» (organisasjonen er ikke ferdig laget i det øyeblikket): aldri en til.
    sjekk('...også når den ble sendt tre ganger samtidig: én videre til admin, ingen av de andre',
        [samtidige.filter((r) => r.status === 302).length, samtidige.filter((r) => r.status !== 302).every((r) => r.tekst.includes(nb['prov.brukt']) || r.tekst.includes(nb['prov.ugyldig']))], [1, true]);
    let besokRader = [];
    for (let i = 0; i < 40 && besokRader.length === 0; i++) {
        if (i) await new Promise((r) => setTimeout(r, 50));
        [besokRader] = await pool.query('SELECT id, hendelse FROM nettsted_besok WHERE id > ? ORDER BY id', [besokFra]);
    }
    await new Promise((r) => setTimeout(r, 200));
    [besokRader] = await pool.query('SELECT id, hendelse FROM nettsted_besok WHERE id > ? ORDER BY id', [besokFra]);
    sjekk('besøksstatistikken har én «prøveperiode startet», ikke en for hvert forsøk', besokRader.map((r) => r.hendelse), ['prove']);
    if (besokRader.length) await pool.query('DELETE FROM nettsted_besok WHERE id IN (?)', [besokRader.map((r) => r.id)]);
    sjekk('innloggingen med passordet virker på showflow-innloggingen', (await lagOkt(basis).post(`/t/${slug}/logg-inn`, { epost, passord: PASSORD })).status, 302);
    sjekk('...personen har norsk, som skjemaet', (await pool.query('SELECT sprak FROM users WHERE tenant_id = ? AND epost = ?', [org.id, epost]))[0][0].sprak, 'nb');

    // Registrert på engelsk (v1.85): siden, personens språk og standardrollene følger skjemaet. Før var alt dette norsk.
    const engEpost = `eng-${tilfeldig()}@${DOMENE}`;
    const engKirke = `Zz Prv Eng ${tilfeldig()}`;
    await sendSkjema({ email: engEpost, church: engKirke, lang: 'en' });
    const [[engReg]] = await pool.query('SELECT token FROM proveregistreringer WHERE epost = ?', [engEpost]);
    const engOkt = lagOkt(basis);
    const norskNettleser = { headers: { 'Accept-Language': 'nb-NO,nb;q=0.9' } };
    const engSide = await engOkt.hent(`/prov/${engReg.token}`, norskNettleser);
    sjekk('engelsk skjema: siden bak lenken er engelsk, også i en norsk nettleser',
        [(engSide.tekst.match(/<html[^>]*\blang="([^"]*)"/) || [])[1], engSide.tekst.includes('name="passordIgjen"')], ['en', true]);
    const engKort = await engOkt.post(`/prov/${engReg.token}`, { csrf: csrfFra(engSide.tekst), passord: 'kort', passordIgjen: 'kort' }, norskNettleser);
    sjekk('...også feilmeldingen om passordet', engKort.tekst.includes(en['prov.feilPassord'].replace('{n}', '8')), true);
    await engOkt.post(`/prov/${engReg.token}`, { csrf: csrfFra(engSide.tekst), passord: PASSORD, passordIgjen: PASSORD }, norskNettleser);
    const engOrg = await tenantMedSlug(proveperiode.lagSlug(engKirke));
    sjekk('...personen får engelsk, og standardrollene har engelske navn',
        [(await pool.query('SELECT sprak FROM users WHERE tenant_id = ? AND epost = ?', [engOrg.id, engEpost]))[0][0].sprak,
            (await pool.query('SELECT navn FROM staffing_roles WHERE tenant_id = ? ORDER BY rekkefolge', [engOrg.id]))[0].map((r) => r.navn)],
        ['en', ['Sound', 'Slides', 'Worship', 'Speaker', 'Service leader']]);

    // ---------------------------------------------------------------
    overskrift('Alt utenom eget domene');
    // ---------------------------------------------------------------
    const innst = await besok.hent(`/t/${slug}/innstillinger`);
    sjekk('eget domene: skjult i innstillingene og stengt', [innst.tekst.includes(`/t/${slug}/admin-url`), (await besok.hent(`/t/${slug}/admin-url`)).status], [false, 403]);
    sjekk('...resten er der, for eksempel personer og SSO', [innst.tekst.includes(`/t/${slug}/admin-personer`), innst.tekst.includes(`/t/${slug}/admin-sso`)], [true, true]);

    // ---------------------------------------------------------------
    overskrift('En konto personen har fra før');
    // ---------------------------------------------------------------
    const kjent = `kjent-${tilfeldig()}@${DOMENE}`;
    await sendSkjema({ email: kjent, church: `Zz Prv Første ${tilfeldig()}` });
    const [[r1]] = await pool.query('SELECT token FROM proveregistreringer WHERE epost = ?', [kjent]);
    const b1 = lagOkt(basis);
    await b1.post(`/prov/${r1.token}`, { csrf: csrfFra((await b1.hent(`/prov/${r1.token}`)).tekst), passord: PASSORD, passordIgjen: PASSORD });
    const kirke2 = `Zz Prv Andre ${tilfeldig()}`;
    await sendSkjema({ email: kjent, church: kirke2 });
    const [[r2]] = await pool.query('SELECT token FROM proveregistreringer WHERE epost = ? AND kirke = ?', [kjent, kirke2]);
    const b2 = lagOkt(basis);
    const side2 = await b2.hent(`/prov/${r2.token}`);
    sjekk('med en bekreftet konto: ingen nye passordfelt, men beskjed om å bruke det personen har',
        [side2.tekst.includes('name="passord"'), side2.tekst.includes(nb['prov.harKonto'].split('{')[0])], [false, true]);
    const start2 = await b2.post(`/prov/${r2.token}`, { csrf: csrfFra(side2.tekst) });
    const [kontoRader] = await pool.query('SELECT DISTINCT konto_id FROM users WHERE epost = ?', [kjent]);
    sjekk('...den andre organisasjonen lages, med den samme kontoen og det samme passordet',
        [start2.status, kontoRader.length, (await lagOkt(basis).post(`/t/${proveperiode.lagSlug(kirke2)}/logg-inn`, { epost: kjent, passord: PASSORD })).status], [302, 1, 302]);

    // ---------------------------------------------------------------
    overskrift('Når tiden er ute, lisens og forlengelse');
    // ---------------------------------------------------------------
    await pool.query('UPDATE tenants SET prove_utloper = NOW() - INTERVAL 1 MINUTE WHERE id = ?', [org.id]);
    const stengt = await besok.hent(`/t/${slug}/admin`);
    const stengtLogin = await lagOkt(basis).hent(`/t/${slug}/logg-inn`);
    sjekk('utløpt: stengt for alle, med en forklaring og hvem de kan kontakte',
        [stengt.status, stengt.tekst.includes(nb['prove.utloptTittel']), stengt.tekst.includes(`mailto:${KONTAKT_TIL}`), stengtLogin.status], [403, true, true, 403]);
    sjekk('...men utlogging virker', (await besok.hent(`/t/${slug}/logg-ut`)).status, 302);
    const master = lagOkt(basis);
    await master.post('/master/logg-inn', { epost: masterEpost, passord: PASSORD });
    const masterSide = await master.hent(`/master/tenants/${org.id}`);
    sjekk('MSP-admin kommer inn i en stengt prøve, og ser den i panelet med knappene',
        [(await master.hent(`/t/${slug}/admin`)).status, masterSide.tekst.includes(`/master/tenants/${org.id}/lisens`), masterSide.tekst.includes(`/master/tenants/${org.id}/forleng`)], [200, true, true]);
    const masterCsrf = csrfFra(masterSide.tekst);
    await master.post(`/master/tenants/${org.id}/forleng`, {});
    sjekk('forleng uten CSRF: ingenting', (await tenantMedSlug(slug)).sek < 0, true);
    await master.post(`/master/tenants/${org.id}/forleng`, { csrf: masterCsrf });
    const forlenget = await tenantMedSlug(slug);
    sjekk('forleng: 14 dager fra i dag (den var gått ut), og åpen igjen', [forlenget.timer >= 14 * 24 - 2 && forlenget.timer <= 14 * 24, (await lagOkt(basis).hent(`/t/${slug}/logg-inn`)).status], [true, 200]);
    sjekk('...og en annen enn MSP-admin får ikke', [(await besok.post(`/master/tenants/${org.id}/lisens`, { csrf })).status, !!(await tenantMedSlug(slug)).prove_utloper], [302, true]);
    const lisens = await master.post(`/master/tenants/${org.id}/lisens`, { csrf: masterCsrf });
    sjekk('lisens: en vanlig kunde, uten sluttdato og uten linja', [lisens.sted, (await tenantMedSlug(slug)).prove_utloper], [`/master/tenants/${org.id}?lagret=lisens`, null]);
    const b3 = lagOkt(basis);
    await b3.post(`/t/${slug}/logg-inn`, { epost, passord: PASSORD });
    const etterLisens = await b3.hent(`/t/${slug}/admin`);
    sjekk('...og eget domene er med igjen', [etterLisens.tekst.includes(nb['prove.linje'].split('{')[0]), (await b3.hent(`/t/${slug}/admin-url`)).status], [false, 200]);
    const innboks = await master.hent(`/master/innboks/${henvendelse.id}`);
    sjekk('henvendelsen i innboksen viser prøveperioden og organisasjonen', [innboks.tekst.includes(nb['prove.innboksTittel']), innboks.tekst.includes(`/master/tenants/${org.id}`)], [true, true]);

    // ---------------------------------------------------------------
    overskrift('Vilkårene og databehandleravtalen godtas når prøveperioden startes');
    // ---------------------------------------------------------------
    // Serveren har testens egne dokumenter (JUSS_MAPPE). Til nå har alle vært utkast, så siden sa ingenting om dem.
    const registreringer = require('../src/repos/proveregistreringer');
    const tenantsRepo = require('../src/repos/tenants');
    const godtatt = async (s) => (await pool.query(
        'SELECT vilkar_godtatt, vilkar_versjon, vilkar_godtatt_av, TIMESTAMPDIFF(SECOND, vilkar_godtatt, NOW()) AS sek FROM tenants WHERE slug = ?', [s]))[0][0];
    sjekk('mens dokumentene er utkast: siden sier ingenting om dem, og ingenting er ført på organisasjonen',
        [side.tekst.includes('id="prov-aksept"'), (await godtatt(slug)).vilkar_godtatt], [false, null]);
    sjekk('...og MSP-admin ser at avtalen ikke er inngått i appen', masterSide.tekst.includes(nb['mst.vilkarIkke']), true);

    const nyReg = async (navn, sprak = 'nb') => {
        const kirkeNavn = `Zz Prv Juss ${tilfeldig()}`;
        const adresse = `${navn}-${tilfeldig()}@${DOMENE}`;
        const token = await registreringer.opprett({ navn: 'Guro Godtar', kirke: kirkeNavn, epost: adresse, sprak });
        return { token, epost: adresse, slug: proveperiode.lagSlug(kirkeNavn) };
    };

    // Bare vilkårene publisert er ikke nok: avtalen er begge dokumentene.
    jussMappe.sett('vilkar', 'nb');
    jussMappe.sett('vilkar', 'en');
    const halv = await nyReg('halv');
    const halvOkt = lagOkt(basis);
    const halvSide = await halvOkt.hent(`/prov/${halv.token}`);
    const halvStart = await halvOkt.post(`/prov/${halv.token}`, { csrf: csrfFra(halvSide.tekst), passord: PASSORD, passordIgjen: PASSORD });
    sjekk('bare vilkårene publisert: fortsatt ingenting på siden, og ingenting ført',
        [halvSide.tekst.includes('id="prov-aksept"'), halvStart.status, (await godtatt(halv.slug)).vilkar_godtatt], [false, 302, null]);

    // Begge publisert: siden sier det, og starten føres.
    jussMappe.alle();
    jussMappe.sett('vilkar', 'nb', { versjon: '1.2' });
    const full = await nyReg('full');
    const fullOkt = lagOkt(basis);
    const fullSide = await fullOkt.hent(`/prov/${full.token}`);
    sjekk('begge publisert: siden sier at starten er et ja, med lenker til de to dokumentene', [
        fullSide.tekst.includes(nb['prov.godtar']), /<a href="\/vilkar" target="_blank" rel="noopener">/.test(fullSide.tekst),
        /<a href="\/databehandleravtale" target="_blank" rel="noopener">/.test(fullSide.tekst), /aria-describedby="prov-aksept"/.test(fullSide.tekst),
    ], [true, true, true, true]);
    await fullOkt.post(`/prov/${full.token}`, { passord: PASSORD, passordIgjen: PASSORD });
    sjekk('uten CSRF: ingen organisasjon, så ingenting er godtatt', Number((await pool.query('SELECT COUNT(*) AS n FROM tenants WHERE slug = ?', [full.slug]))[0][0].n), 0);
    const fullStart = await fullOkt.post(`/prov/${full.token}`, { csrf: csrfFra(fullSide.tekst), passord: PASSORD, passordIgjen: PASSORD });
    const fort = await godtatt(full.slug);
    sjekk('startet: tidspunktet, versjonene og hvem som trykket, står på organisasjonen',
        [fullStart.status, fort.sek >= 0 && fort.sek < 120, fort.vilkar_versjon, fort.vilkar_godtatt_av],
        [302, true, 'vilkår 1.2, databehandleravtale 1.0', `Guro Godtar <${full.epost}>`]);
    const fullOrg = await tenantMedSlug(full.slug);
    const fullMaster = await master.hent(`/master/tenants/${fullOrg.id}`);
    sjekk('MSP-admin ser hvem og hvilke versjoner, og ikke lenger «ikke godtatt»',
        [fullMaster.tekst.includes(`Guro Godtar &lt;${full.epost}&gt;`), fullMaster.tekst.includes('vilkår 1.2, databehandleravtale 1.0'), fullMaster.tekst.includes(nb['mst.vilkarIkke'])],
        [true, true, false]);
    sjekk('godkjenningen føres bare én gang: et senere forsøk flytter verken tidspunktet eller versjonen',
        [await tenantsRepo.settVilkarGodtatt(fullOrg.id, 'noe annet', 'en annen'), (await godtatt(full.slug)).vilkar_versjon, (await godtatt(full.slug)).vilkar_godtatt_av],
        [false, 'vilkår 1.2, databehandleravtale 1.0', `Guro Godtar <${full.epost}>`]);
    sjekk('...og den følger organisasjonen når den lastes', (await tenantsRepo.hentTenantVedId(fullOrg.id)).vilkar.versjon, 'vilkår 1.2, databehandleravtale 1.0');
    sjekk('...mens en organisasjon uten har ingenting', (await tenantsRepo.hentTenantVedId((await tenantMedSlug(halv.slug)).id)).vilkar, null);

    const engelsk = await nyReg('eng', 'en');
    const engelskSide = await lagOkt(basis).hent(`/prov/${engelsk.token}`);
    sjekk('en som registrerte seg på engelsk, får setningen på engelsk med lenker til de engelske sidene',
        [engelskSide.tekst.includes(en['prov.godtar']), /<a href="\/terms"/.test(engelskSide.tekst), /<a href="\/dpa"/.test(engelskSide.tekst)], [true, true, true]);

    // ---------------------------------------------------------------
    overskrift('Påminnelser og sletting (timesjobben)');
    // ---------------------------------------------------------------
    const p = await tenantMedSlug(proveperiode.lagSlug(kirke2));
    const kanari = await tenantMedSlug((await pool.query("SELECT slug FROM tenants WHERE navn LIKE 'Zz Prv Første%'"))[0][0].slug);
    const fl = { grunnUrl: basis };
    await pool.query("UPDATE tenants SET prove_utloper = NOW() + INTERVAL 6 DAY, prove_varslet = '' WHERE id IN (?)", [[p.id, kanari.id]]);
    await pool.query('UPDATE henvendelser SET ulest = FALSE WHERE epost = ?', [kjent]);
    const f1 = stub.meldinger.length;
    const k1 = await proveperiode.kjor({ ...fl, bare: [p.id] });
    const paaminnelse = stub.meldinger[stub.meldinger.length - 1] || {};
    sjekk('7 dager før: én e-post til administratoren, med datoen, og bare for testens egen',
        [k1.sendt, stub.meldinger.length - f1, paaminnelse.to, (paaminnelse.subject || '').includes(kirke2), (await pool.query('SELECT prove_varslet FROM tenants WHERE id = ?', [kanari.id]))[0][0].prove_varslet],
        [1, 1, [kjent], true, '']);
    sjekk('...og henvendelsen er ulest i innboksen igjen', (await pool.query('SELECT MAX(ulest) AS u FROM henvendelser WHERE epost = ?', [kjent]))[0][0].u, 1);
    sjekk('...en gang: neste kjøring sender ikke den samme', (await proveperiode.kjor({ ...fl, bare: [p.id] })).sendt, 0);
    await pool.query('UPDATE tenants SET prove_utloper = NOW() + INTERVAL 12 HOUR WHERE id = ?', [p.id]);
    sjekk('1 dag før: den andre påminnelsen', [(await proveperiode.kjor({ ...fl, bare: [p.id] })).sendt, (await pool.query('SELECT prove_varslet FROM tenants WHERE id = ?', [p.id]))[0][0].prove_varslet], [1, 'sju,en']);
    await pool.query('UPDATE tenants SET prove_utloper = NOW() - INTERVAL 59 DAY WHERE id IN (?)', [[p.id, kanari.id]]);
    sjekk('59 dager etter: står fortsatt', [(await proveperiode.kjor({ ...fl, bare: [p.id] })).slettet, !!(await tenantMedSlug(p.slug))], [0, true]);
    await pool.query('UPDATE tenants SET prove_utloper = NOW() - INTERVAL 61 DAY WHERE id IN (?)', [[p.id, kanari.id]]);
    const vanlig = await tenantsRepo.opprett({ slug: `${PREFIKS}vanlig-${tilfeldig()}`, navn: 'Zz Prv Vanlig', kalenderDomene: 'test.local', opprettetAv: null });
    const k3 = await proveperiode.kjor({ ...fl, bare: [p.id, vanlig] });
    sjekk('61 dager etter: slettet; en annen prøve utenfor `bare` og en vanlig kunde står',
        [k3.slettet, await tenantMedSlug(p.slug), !!(await tenantMedSlug(kanari.slug)), !!(await tenantsRepo.hentTenantVedId(vanlig))], [1, null, true, true]);
    sjekkSant('registreringen overlever at organisasjonen er slettet (uten kobling)', (await pool.query('SELECT tenant_id FROM proveregistreringer WHERE token = ?', [r2.token]))[0][0].tenant_id === null);
}

(async () => {
    let kode = 1;
    let server = null;
    let stub = null;
    try {
        const gamle = await ryddBort();
        if (gamle > 0) console.log(`(ryddet bort ${gamle} testorganisasjon(er) fra en tidligere kjøring)`);
        stub = await lagEpostStub();
        jussMappe = lagJussMappe();
        jussMappe.alle({ status: 'utkast' });
        server = await startServer({
            JUSS_MAPPE: jussMappe.mappe,
            SMTP2GO_API_KEY: 'test-nokkel', EPOST_FRA: `post@${DOMENE}`, SMTP2GO_API_URL: `http://127.0.0.1:${stub.port}/v3/email/send`, KONTAKT_TIL,
        });
        // Påminnelsene sendes fra testen selv (proveperiode.kjor). config er lest fra .env da modulene ble lastet,
        // så den pekes til det samme falske API-et her, før noe sendes: en ekte nøkkel i .env skal aldri brukes av testen.
        Object.assign(config.epost, { apiNokkel: 'test-nokkel', fra: `post@${DOMENE}`, apiUrl: `http://127.0.0.1:${stub.port}/v3/email/send` });
        config.kontakt.til = KONTAKT_TIL;
        console.log(`(starter egen server på ${server.basis})`);
        const masterEpost = `master-${tilfeldig()}@${DOMENE}`;
        await pool.query('INSERT INTO master_admins (epost, passord_hash, navn) VALUES (?, ?, ?)', [masterEpost, bcrypt.hashSync(PASSORD, 4), 'Prøvemaster']);
        await kjor(server.basis, stub, masterEpost);
    } catch (e) {
        feil('Uventet feil under kjøring: ' + e.stack);
    } finally {
        if (server) await server.stopp();
        if (stub) stub.server.close();
        if (jussMappe) jussMappe.fjern();
        const ryddet = await ryddBort();
        console.log(`\n(ryddet bort ${ryddet} testorganisasjon(er))`);
    }
    kode = oppsummer();
    await pool.end();
    process.exit(kode);
})();

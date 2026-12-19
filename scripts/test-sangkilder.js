/**
 * Sanger fra sangbibliotek som lovsang.no (v1.105, src/sangkilder/, /admin-sanger/hent).
 *
 * Sjekker at
 *  - leseren for lovsang.no tåler særtilfellene i tekstfilene (hardt mellomrom i akkorder, T/m over flere linjer, delnavn
 *    uten kolon og forkortet, tittel og artist gjentatt før første del, manglende eller feil tittel, søppel over hodet),
 *    og at sangsiden og sitemap leses riktig;
 *  - katalogen bare henter det som er nytt eller endret, merker det som er borte (ikke når sitemap er tomt eller halvt),
 *    stopper ved 429 og beholder gammel data når en sang feiler;
 *  - importen fyller bare det som mangler, aldri lager to av samme sang, og bare røres av admin og ansatt i egen
 *    organisasjon, ikke i en demo og ikke når kilden er slått av.
 *
 * Kjøres med: npm run test-sangkilder. All sangtekst her er oppdiktet. Katalograder fra testen har kilde og kilde_id som
 * begynner med «zz-sk-», og organisasjonene slug som begynner med «zz-sk-»; alt slettes etterpå.
 *
 * Testen legger aldri noe under den ekte kilden «lovsang» (og rører ikke statusen dens i `sangkilder`): en
 * utviklingsserver mot samme database kan ta en runde for lovsang.no når som helst, og runden merker alt under «lovsang»
 * som ikke står i sitemap, som borte. Importen bruker derfor sin egen kilde, lagt til i testens server av
 * scripts/sangkilde-prove.js.
 */
require('dotenv').config();
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');
const usersRepo = require('../src/repos/users');
const tenantsRepo = require('../src/repos/tenants');
const sangerRepo = require('../src/repos/sanger');
const katalogRepo = require('../src/repos/sangkatalog');
const nb = require('../locales/nb.json');
const { formaterDato } = require('../src/helpers');
const lovsang = require('../src/sangkilder/lovsang');
const felles = require('../src/sangkilder/felles');
const kilder = require('../src/sangkilder');
const katalog = require('../src/sangkilder/katalog');
const { lagTeller, lagOkt, csrfFra, startServer } = require('./testhjelp');
const prove = require('./sangkilde-prove');

const teller = lagTeller();
const sjekk = teller.sjekk.bind(teller);
const { overskrift, oppsummer } = teller;

// Oppdiktet sang i samme format som tekstfilene på lovsang.no.
const TEKST = `﻿Prøvesang (Live)
Prøvebandet
Key: A
Tempo: 84
Time: 4/4
Album: Prøvealbum
Published: 2024
Copyright: Prøveforlaget
T/m: Ola Nordmann, Kari Nordmann

Fadein:
[|] [A] [|] [E] [|]

Vers 1:
[A]Her er en opp[E]diktet linje
Og [F#m]enda en [D]linje

Refreng:
Vi [A]synger om [E]morgenen
`;

const deler = (s) => s.deler.map((d) => [d.navn, d.linjer]);
const navn = (s) => s.deler.map((d) => d.navn);

function leseren() {
    overskrift('Leseren for lovsang.no');
    let s = lovsang.lesTekst(TEKST.replace(/\n/g, '\r\n'));
    sjekk('hodet', [s.tittel, s.artist, s.toneart, s.tempoBpm, s.taktart, s.album, s.aar, s.opphavsrett, s.laatskriver],
        ['Prøvesang (Live)', 'Prøvebandet', 'A', 84, '4/4', 'Prøvealbum', '2024', 'Prøveforlaget', 'Ola Nordmann, Kari Nordmann']);
    sjekk('delene med akkordene urørt', deler(s), [
        ['Fadein', ['[|] [A] [|] [E] [|]']],
        ['Vers 1', ['[A]Her er en opp[E]diktet linje', 'Og [F#m]enda en [D]linje']],
        ['Refreng', ['Vi [A]synger om [E]morgenen']]]);

    s = lovsang.lesTekst('Bare tittel\nArtist\n\nVers:\nLinje');
    sjekk('uten hode', [s.tittel, s.artist, s.toneart, s.tempoBpm, deler(s)], ['Bare tittel', 'Artist', '', null, [['Vers', ['Linje']]]]);

    s = lovsang.lesTekst('Tittel\nArtist\nT/m: Ola Nordmann, Per\nHansen. Oversatt av Kari:\nPublished: 2002\n\nVers 1:\nLinje');
    sjekk('T/m over flere linjer', [s.laatskriver, s.aar, navn(s)], ['Ola Nordmann, Per Hansen. Oversatt av Kari:', '2002', ['Vers 1']]);

    s = lovsang.lesTekst('Tittel\nArtist\n\nVers 1:\n[Am ]Allmektig Gud\n[Em7]    [ G ]');
    sjekk('hardt mellomrom i akkorder', deler(s)[0][1], ['[Am]Allmektig Gud', '[Em7]    [G]']);

    s = lovsang.lesTekst('Tittel\nArtist\n\nINTRO\n[Em]\n\nRef:\nLinje\n\nREFR 2:\nLinje\n\nVERS 2\nLinje\n\nOUTRO:\n[G]');
    sjekk('delnavn uten kolon og forkortet', navn(s), ['Intro', 'Refreng', 'Refreng 2', 'Vers 2', 'Outro']);

    s = lovsang.lesTekst('Tittel\nArtist\nKey: D\n\nTittel\nArtist\nT/M: Ola Nordmann\n\nIntro:\n[D]');
    sjekk('tittel, artist og T/M gjentatt før første del', [s.laatskriver, deler(s)], ['Ola Nordmann', [['Intro', ['[D]']]]]);
    s = lovsang.lesTekst('Hellige ting\nArtist\nKey: A\n\nHellige ting\n\nVers 1:\nLinje');
    sjekk('tittelen gjentatt alene', navn(s), ['Vers 1']);
    s = lovsang.lesTekst('Hellig\nArtist\n\n[D]Ord\nHellig');
    sjekk('tittelen som linje i sangteksten står', deler(s)[0][1], ['[D]Ord', 'Hellig']);

    s = lovsang.lesTekst('Bandet (feat. Solist)\nKey: D\n\nVers:\nLinje', { tittel: 'In Your Name' });
    sjekk('tittelen mangler i filen', [s.tittel, s.artist, s.toneart], ['In Your Name', 'Bandet (feat. Solist)', 'D']);
    s = lovsang.lesTekst('Riktig tittel\nBandet\nKey: D\n\nVers:\nLinje', { tittel: 'Riktig Tittel' });
    sjekk('samme tittel med andre store bokstaver', [s.tittel, s.artist], ['Riktig tittel', 'Bandet']);

    s = lovsang.lesTekst('Alfa og Omega\nBandet\nKey: E\n\nVers:\nOppdiktet', { slug: 'all-aere-til-deg-bandet', tittel: 'All ære til deg' });
    sjekk('feil tittel i filen: adressen avgjør', [s.tittel, s.artist], ['All ære til deg', 'Bandet']);
    s = lovsang.lesTekst('Hensikt\nBandet\nKey: E\n\nVers:\nTenk', { slug: 'hensikt-bandet', tittel: 'Høye fjell' });
    sjekk('feil tittel på siden: adressen avgjør', s.tittel, 'Hensikt');
    s = lovsang.lesTekst('Ett nytt liv\nBandet\n\nVers:\nX', { slug: 'et-nytt-liv-live-fra-studio-bla', tittel: 'Et nytt liv (Live fra Studio Blå)' });
    sjekk('live-tittel fra siden passer med adressen', s.tittel, 'Et nytt liv (Live fra Studio Blå)');

    s = lovsang.lesTekst('sa\nas\nKey: G\nAlbum: asd\nPublished: ads\n\nLøft Opp\nEivind\nKey: C\nTempo: 110\n\nVers 1:\n[C]Ord',
        { slug: 'loft-opp-eivind', tittel: 'Løft Opp' });
    sjekk('søppel over det riktige hodet', [s.tittel, s.artist, s.toneart, s.tempoBpm, s.album, s.aar, deler(s)],
        ['Løft Opp', 'Eivind', 'C', 110, '', '', [['Vers 1', ['[C]Ord']]]]);

    s = lovsang.lesTekst('Tittel\nArtist\n\nVers 1:\nRefreng i hjertet\nBro over elven');
    sjekk('en vanlig linje er ikke et delnavn', deler(s), [['Vers 1', ['Refreng i hjertet', 'Bro over elven']]]);

    overskrift('ChordPro');
    sjekk('toneart øverst og delene som kommentarer', lovsang.chordpro(lovsang.lesTekst(TEKST)),
        '{key: A}\n\n{comment: Fadein}\n[|] [A] [|] [E] [|]\n\n{comment: Vers 1}\n[A]Her er en opp[E]diktet linje\n'
        + 'Og [F#m]enda en [D]linje\n\n{comment: Refreng}\nVi [A]synger om [E]morgenen\n');
    sjekk('uten toneart og uten delnavn', lovsang.chordpro(lovsang.lesTekst('Tittel\nArtist\n\n[D]Linje')), '[D]Linje\n');

    overskrift('Titler og artister');
    sjekk('renTittel', ['Hellig (Live)', 'Prinsen av Fred (Live fra Studio Blå)', 'Du (som er)'].map(felles.renTittel),
        ['Hellig', 'Prinsen av Fred', 'Du (som er)']);
    sjekk('tittelNokkel', [felles.tittelNokkel(' Vi  Takker deg '), felles.tittelNokkel('Nàde') === felles.tittelNokkel('Nàde')],
        ['vi takker deg', true]);
    sjekk('sammeOpphav', [
        felles.sammeOpphav('', 'Impuls'),
        felles.sammeOpphav('Impuls', 'Impuls Lovsang'),
        felles.sammeOpphav('Hillsong Worship', 'Impuls Ola Nordmann'),
        felles.sammeOpphav('Ola Nordmann', 'Bandet Ola Nordmann, Kari'),
        felles.sammeOpphav('Bandet Ole', 'Andre Lovsang'),
        // Bare vanlige ord («Lovsang Band») sier ingenting om hvem det er, og regnes som tom artist.
        felles.sammeOpphav('Lovsang Band', 'Andre Lovsang'),
    ], [true, true, false, true, false, true]);
    sjekk('harAkkorder', ['[G]Amazing grace', '{comment: Vers}\nBare tekst (x2)', '', null, 'Halleluja [x2]'].map(felles.harAkkorder),
        [true, false, false, false, false]);

    overskrift('Sangsiden og sitemap');
    const side = lovsang.lesSide(`<html><body><h1 class="dm-page-title">Prøvesang &amp; mer</h1>
<h1 class="dm-page-title hide w-dyn-bind-empty"></h1>
<div><div>Tema:</div><div role="list"><div role="listitem"><a href="/sanger/tilbedelse" class="dm-button">Tilbedelse</a></div>
<div role="listitem"><a href="/sanger/takk-og-lovprisning" class="dm-button">Takk og lovprisning</a></div></div></div>
<div><div>Produsent(er):</div><a href="/sanger/annet">Ikke tema</a></div>
<script>initializeSongPage("https://cdn.prod.website-files.com/abc/Pr%C3%B8vesang%20(A).txt")</script></body></html>`);
    sjekk('siden', side, { chordproUrl: 'https://cdn.prod.website-files.com/abc/Pr%C3%B8vesang%20(A).txt', tema: ['Tilbedelse', 'Takk og lovprisning'], tittel: 'Prøvesang & mer' });
    sjekk('siden uten tekstfil', lovsang.lesSide('<html><h1 class="dm-page-title">X</h1></html>').chordproUrl, '');
    sjekk('sitemap: bare sangene, én gang hver, med endret', lovsang.lesSitemap(`<?xml version="1.0"?><urlset>
<url><loc>https://www.lovsang.no/sang/b-sang</loc><lastmod>2024-07-02T19:44:26.516Z</lastmod></url>
<url><loc>https://www.lovsang.no/album/et-album</loc></url>
<url><loc>https://www.lovsang.no/sang/a-sang</loc></url>
<url><loc>https://www.lovsang.no/sang/a-sang</loc></url>
<url><loc>https://www.lovsang.no/sanger/tilbedelse</loc></url></urlset>`), [
        { kildeId: 'a-sang', lenke: 'https://www.lovsang.no/sang/a-sang', endret: '' },
        { kildeId: 'b-sang', lenke: 'https://www.lovsang.no/sang/b-sang', endret: '2024-07-02T19:44:26.516Z' }]);
}

async function hentSangen() {
    overskrift('Henting av én sang');
    const kall = [];
    const sider = {
        'https://www.lovsang.no/sang/provesang-bandet': `<h1 class="dm-page-title">Prøvesang (Live)</h1>
<div>Tema:</div><a href="/sanger/jul">Jul</a><script>initializeSongPage("https://cdn.prod.website-files.com/x/Pr%C3%B8vesang.txt")</script>`,
        'https://cdn.prod.website-files.com/x/Pr%C3%B8vesang.txt': TEKST,
        'https://www.lovsang.no/sang/utenfor': '<script>initializeSongPage("https://ondsinnet.example/sang.txt")</script>',
    };
    const hent = async (adresse) => {
        kall.push(adresse);
        if (!(adresse in sider)) throw new Error('ukjent ' + adresse);
        return sider[adresse];
    };
    let ventet = 0;
    const vent = async () => { ventet++; };
    const rad = await lovsang.hentSang({ kildeId: 'provesang-bandet', lenke: 'https://www.lovsang.no/sang/provesang-bandet', endret: 'x' }, { hent, vent });
    sjekk('feltene', [rad.tittel, rad.artist, rad.toneart, rad.tempoBpm, rad.taktart, rad.laatskriver, rad.opphavsrett, rad.album, rad.aar, rad.tema],
        ['Prøvesang (Live)', 'Prøvebandet', 'A', 84, '4/4', 'Ola Nordmann, Kari Nordmann', 'Prøveforlaget', 'Prøvealbum', '2024', ['Jul']]);
    sjekk('akkordarket', rad.chordpro.startsWith('{key: A}\n\n{comment: Fadein}\n'), true);
    sjekk('to forespørsler og en pause etter hver', [kall.length, ventet], [2, 2]);
    let feil = null;
    try {
        await lovsang.hentSang({ kildeId: 'utenfor', lenke: 'https://www.lovsang.no/sang/utenfor' }, { hent, vent });
    } catch (e) {
        feil = e.message;
    }
    sjekk('tekstfil på et annet nettsted hentes ikke', [feil !== null, kall.includes('https://ondsinnet.example/sang.txt')], [true, false]);
}

const PREFIKS = 'zz-sk-';
const MERKE = crypto.randomBytes(3).toString('hex');
/** Om en verdi fra databasen inneholder teksten. Tåler null og en rad som mangler (gir false, ikke et krasj). */
const inneholder = (verdi, tekst) => String(verdi ?? '').includes(tekst);

async function ryddBort() {
    await pool.query('DELETE FROM sangkatalog WHERE kilde LIKE ? OR kilde_id LIKE ?', [PREFIKS + '%', PREFIKS + '%']);
    await pool.query('DELETE FROM sangkilder WHERE kilde LIKE ?', [PREFIKS + '%']);
    const [rader] = await pool.query('SELECT id FROM tenants WHERE slug LIKE ?', [PREFIKS + '%']);
    for (const r of rader) {
        await pool.query('DELETE FROM feillogg WHERE siste_tenant_id = ?', [r.id]);
        await pool.query('DELETE FROM tenants WHERE id = ?', [r.id]);
    }
    const [kontoer] = await pool.query('SELECT id FROM kontoer WHERE epost LIKE ?', [`%@${PREFIKS}%`]);
    await usersRepo.ryddKontoer({ bare: kontoer.map((k) => k.id) });
}

/** Et oppdiktet lovsang.no: sitemap, sider og tekstfiler som kan endres underveis, og hver adresse som ble hentet. */
function falsktNettsted() {
    const n = {
        sanger: {}, // kildeId -> { endret, tittel, tekst, feil }
        kall: [],
        stoppVed: null,
        async hent(adresse) {
            n.kall.push(adresse);
            if (n.stoppVed && adresse.includes(n.stoppVed)) {
                const f = new Error('svarte 429');
                f.stopp = true;
                throw f;
            }
            if (adresse.endsWith('/sitemap.xml')) {
                return '<urlset>' + Object.entries(n.sanger).map(([id, s]) =>
                    `<url><loc>https://www.lovsang.no/sang/${id}</loc>${s.endret ? `<lastmod>${s.endret}</lastmod>` : ''}</url>`).join('') + '</urlset>';
            }
            const side = adresse.match(/\/sang\/(.+)$/);
            if (side && n.sanger[side[1]]) {
                if (n.sanger[side[1]].feil) throw new Error('svarte 500');
                return `<h1 class="dm-page-title">${n.sanger[side[1]].tittel}</h1><div>Tema:</div><a href="/sanger/jul">Jul</a>`
                    + `<script>initializeSongPage("https://cdn.prod.website-files.com/x/${side[1]}.txt")</script>`;
            }
            const fil = adresse.match(/\/x\/(.+)\.txt$/);
            if (fil && n.sanger[fil[1]]) return n.sanger[fil[1]].tekst;
            throw new Error('ukjent adresse ' + adresse);
        },
        sang(id, tittel, endret, ekstra = '') {
            n.sanger[id] = { tittel, endret, tekst: `${tittel}\nPrøvebandet\nKey: D\nT/m: Ola Nordmann\n${ekstra ? ekstra + '\n' : ''}\nVers 1:\n[D]Oppdiktet ${tittel}` };
        },
    };
    return n;
}

async function katalogen() {
    overskrift('Katalogen');
    const kilde = { ...lovsang, navn: `${PREFIKS}${MERKE}` };
    const nett = falsktNettsted();
    let pauser = 0;
    const valg = { hent: nett.hent, vent: async () => { pauser++; } };
    const rader = async () => (await pool.query('SELECT * FROM sangkatalog WHERE kilde = ? ORDER BY kilde_id', [kilde.navn]))[0];
    const kjor = async () => {
        nett.kall = [];
        return katalog.oppdaterKilde(kilde, valg);
    };

    nett.sang('a-sang', 'Alfa', '2024-01-01T00:00:00Z', 'Tempo: 72\nTime: 6/8');
    nett.sang('b-sang', 'Beta', '2024-01-01T00:00:00Z');
    let r = await kjor();
    let alle = await rader();
    sjekk('to nye sanger hentes', [r.hentet, r.feil, r.stoppet, alle.map((x) => x.kilde_id)], [2, 0, null, ['a-sang', 'b-sang']]);
    sjekk('feltene og akkordarket lagres', [alle[0].tittel, alle[0].artist, alle[0].toneart, alle[0].tempo_bpm, alle[0].taktart, alle[0].laatskriver,
        JSON.parse(alle[0].tema), alle[0].chordpro, alle[0].lenke, alle[0].endret_hos_kilde],
    ['Alfa', 'Prøvebandet', 'D', 72, '6/8', 'Ola Nordmann', ['Jul'], '{key: D}\n\n{comment: Vers 1}\n[D]Oppdiktet Alfa\n',
        'https://www.lovsang.no/sang/a-sang', '2024-01-01T00:00:00Z']);
    sjekk('en pause etter hver forespørsel', pauser, 5);

    r = await kjor();
    sjekk('uendret i sitemap: bare sitemap hentes', [r.hentet, nett.kall.length], [0, 1]);

    nett.sang('b-sang', 'Beta ny', '2025-02-02T00:00:00Z');
    r = await kjor();
    alle = await rader();
    sjekk('endret i sitemap: bare den hentes igjen', [r.hentet, nett.kall.filter((k) => k.includes('/sang/')), alle[1].tittel],
        [1, ['https://www.lovsang.no/sang/b-sang'], 'Beta ny']);

    nett.sanger['a-sang'].endret = '2025-03-03T00:00:00Z';
    nett.sanger['a-sang'].feil = true;
    r = await kjor();
    alle = await rader();
    sjekk('en sang som feiler, beholder den gamle dataen og får feilen', [r.hentet, r.feil, alle[0].tittel, alle[0].endret_hos_kilde, Boolean(alle[0].feil)],
        [0, 1, 'Alfa', '2024-01-01T00:00:00Z', true]);
    nett.sanger['a-sang'].feil = false;
    r = await kjor();
    alle = await rader();
    sjekk('neste gang prøves den igjen, og feilen er borte', [r.hentet, alle[0].endret_hos_kilde, alle[0].feil], [1, '2025-03-03T00:00:00Z', null]);

    nett.sang('c-sang', 'Gamma', '2024-01-01T00:00:00Z');
    await kjor();
    const sitemap = nett.sanger;
    nett.sanger = {};
    r = await kjor();
    sjekk('tomt sitemap: ingenting merkes borte', [r.borte, Boolean(r.stoppet), (await rader()).filter((x) => x.borte).length], [0, true, 0]);
    nett.sanger = { 'a-sang': sitemap['a-sang'] };
    r = await kjor();
    sjekk('sitemap med under halvparten: ingenting merkes borte', [r.borte, Boolean(r.stoppet)], [0, true]);
    nett.sanger = { 'a-sang': sitemap['a-sang'], 'b-sang': sitemap['b-sang'] };
    r = await kjor();
    alle = await rader();
    sjekk('en sang som er borte fra sitemap, merkes borte', [r.borte, alle.map((x) => Boolean(x.borte))], [1, [false, false, true]]);
    nett.sanger = sitemap;
    r = await kjor();
    alle = await rader();
    sjekk('kommer den tilbake, hentes den igjen', [r.hentet, alle.map((x) => Boolean(x.borte))], [1, [false, false, false]]);

    nett.sang('d-sang', 'Delta', '2024-01-01T00:00:00Z');
    nett.sang('e-sang', 'Epsilon', '2024-01-01T00:00:00Z');
    nett.stoppVed = '/sang/d-sang';
    r = await kjor();
    sjekk('429 stopper runden', [r.hentet, Boolean(r.stoppet), nett.kall.some((k) => k.includes('e-sang'))], [0, true, false]);
    nett.stoppVed = null;

    overskrift('Bakgrunnsjobben');
    await pool.query('DELETE FROM sangkilder WHERE kilde = ?', [kilde.navn]);
    let runder = await katalog.oppdaterAlle({ ...valg, kilder: [kilde] });
    sjekk('første gang hentes det som mangler', runder.map((x) => [x.kilde, x.hentet]), [[kilde.navn, 2]]);
    runder = await katalog.oppdaterAlle({ ...valg, kilder: [kilde] });
    sjekk('innen 20 timer gjør den ingenting', runder, []);
    const [[status]] = await pool.query('SELECT sist_sjekket IS NOT NULL AS sjekket, sist_feil FROM sangkilder WHERE kilde = ?', [kilde.navn]);
    sjekk('når kilden sist ble sjekket, står i databasen', [status.sjekket, status.sist_feil], [1, null]);

    const forrige = process.env.SANGKILDER_AV;
    process.env.SANGKILDER_AV = 'alle';
    sjekk('SANGKILDER_AV=alle slår av alle kildene', kilder.aktive().length, 0);
    process.env.SANGKILDER_AV = 'lovsang';
    sjekk('SANGKILDER_AV=lovsang slår av lovsang.no', [kilder.aktive().some((k) => k.navn === 'lovsang'), kilder.finn('lovsang')], [false, null]);
    process.env.SANGKILDER_AV = '';
    sjekk('uten SANGKILDER_AV er lovsang.no på', kilder.finn('lovsang') && kilder.finn('lovsang').navn, 'lovsang');
    if (forrige === undefined) delete process.env.SANGKILDER_AV;
    else process.env.SANGKILDER_AV = forrige;
}

const PASSORD = 'Testpassord123!';

async function lagOrganisasjon(navn, personer) {
    const slug = `${PREFIKS}${navn}-${MERKE}`;
    const tenantId = await tenantsRepo.opprett({ slug, navn: `Zz Sangkilder ${navn}`, kalenderDomene: 'test.local', opprettetAv: null });
    const o = { tenantId, slug, B: `/t/${slug}` };
    const hash = bcrypt.hashSync(PASSORD, 4);
    for (const [nokkel, rolle] of personer) {
        const u = await usersRepo.opprettInvitasjon(tenantId, { navn: nokkel[0].toUpperCase() + nokkel.slice(1), epost: `${nokkel}@${slug}.local`, rolle });
        await usersRepo.settPassordOgAktiver(u.id, hash);
        o[nokkel] = u.id;
    }
    return o;
}

async function loggInn(basis, org, nokkel) {
    const okt = lagOkt(basis);
    const r = await okt.post(org.B + '/logg-inn', { epost: `${nokkel}@${org.slug}.local`, passord: PASSORD });
    if (r.status !== 302) throw new Error(`innlogging som ${nokkel} feilet (${r.status})`);
    return okt;
}

/** { katalog-id: status } og de som ikke kan velges, fra importsiden. */
function lesRader(html) {
    const status = {};
    for (const [, id, s] of html.matchAll(/data-katalog="(\d+)" data-status="(\w+)"/g)) status[id] = s;
    const stengt = [...html.matchAll(/name="valgt" value="(\d+)" disabled/g)].map((m) => m[1]);
    return { status, stengt };
}

async function importen() {
    overskrift('Importen');
    const ORD = `Zzsk${MERKE}`;
    // Testens egen kilde (scripts/sangkilde-prove.js), ikke «lovsang»: se øverst i fila.
    const KILDE = `${PREFIKS}${MERKE}-imp`;
    const katalograd = async (n, tittel, felt = {}, tekst = `[D]Oppdiktet ${n}`) => {
        const kildeId = `${PREFIKS}${MERKE}-${n}`;
        await katalogRepo.lagre(KILDE, { kildeId, lenke: `https://www.lovsang.no/sang/${kildeId}`, endret: 'x' }, {
            tittel: `${ORD} ${tittel}`, artist: 'Prøvebandet', toneart: 'D', tempoBpm: 76, taktart: '4/4', laatskriver: 'Ola Nordmann',
            opphavsrett: 'Prøveforlaget', album: 'Prøvealbum', aar: '2024', tema: [], chordpro: `{key: D}\n\n{comment: Vers 1}\n${tekst}\n`, ...felt });
        const [[rad]] = await pool.query('SELECT id FROM sangkatalog WHERE kilde = ? AND kilde_id = ?', [KILDE, kildeId]);
        return String(rad.id);
    };
    const K = {
        ny: await katalograd(1, 'Ny sang', { tema: ['Jul'] }),
        utenAkkorder: await katalograd(2, 'Uten akkorder'),
        medAkkorder: await katalograd(3, 'Med akkorder'),
        komplett: await katalograd(4, 'Komplett'),
        tvetydig: await katalograd(5, 'Tvetydig'),
        annenArtist: await katalograd(6, 'Annen artist'),
        arkivert: await katalograd(7, 'Arkivert (Live)'),
        borte: await katalograd(8, 'Borte'),
        samtidig: await katalograd(9, 'Samtidig'),
    };
    await pool.query('UPDATE sangkatalog SET borte = TRUE WHERE id = ?', [K.borte]);

    const A = await lagOrganisasjon('a', [['admin', 'admin'], ['ansatt', 'ansatt'], ['medlem', 'member']]);
    const Bo = await lagOrganisasjon('b', [['admin', 'admin']]);
    const sang = (o, tittel, data = {}) => sangerRepo.opprett(o.tenantId, { tittel: `${ORD} ${tittel}`, ...data }, null);
    const S = {
        utenAkkorder: await sang(A, 'Uten akkorder', { chordproTekst: '{comment: Vers}\nBare vår tekst' }),
        medAkkorder: await sang(A, 'Med akkorder', { artist: 'Prøvebandet', chordproTekst: '[G]Egen tekst', notat: 'Vårt notat' }),
        komplett: await sang(A, 'Komplett', { artist: 'Prøvebandet', standardToneart: 'E', standardTempoBpm: 70, standardTaktart: '3/4',
            chordproTekst: '[E]Hel', notat: 'Ferdig' }),
        tvetydig1: await sang(A, 'Tvetydig'),
        tvetydig2: await sang(A, 'Tvetydig'),
        annenArtist: await sang(A, 'Annen artist', { artist: 'Hillsong Worship' }),
        arkivert: await sang(A, 'Arkivert'),
        iB: await sang(Bo, 'Ny sang'),
    };
    await sangerRepo.settArkivert(A.tenantId, S.arkivert, true);
    const radFor = async (id) => (await pool.query('SELECT * FROM sanger WHERE id = ?', [id]))[0][0];
    const antall = async (o) => (await pool.query('SELECT COUNT(*) AS n FROM sanger WHERE tenant_id = ? AND tittel LIKE ?', [o.tenantId, `${ORD}%`]))[0][0].n;
    const fraFor = {};
    for (const [navn, id] of Object.entries(S)) fraFor[navn] = await radFor(id);

    // Siden viser når kilden sist ble sjekket. Statusen er kildens egen og ryddes med resten (`ryddBort`).
    await katalogRepo.settStatus(KILDE, { sjekket: true, feil: null });
    let server = await startServer({ SANGKILDER_AV: '', SANGKILDE_PROVE: KILDE }, { forhand: [require.resolve('./sangkilde-prove')] });
    try {
        const { basis } = server;
        const admin = await loggInn(basis, A, 'admin');
        const ansatt = await loggInn(basis, A, 'ansatt');
        const medlem = await loggInn(basis, A, 'medlem');
        const SIDE = `${A.B}/admin-sanger/hent`;
        const LISTE = `${SIDE}?kilde=${KILDE}&sok=${ORD}`;

        let r = await admin.hent(`${A.B}/admin-sanger`);
        sjekk('Sangbiblioteket har lenken', [r.status, r.tekst.includes(`href="${SIDE}"`)], [200, true]);
        r = await ansatt.hent(SIDE);
        sjekk('med to kilder: lovsang.no først, og kilden kan velges', [r.status, r.tekst.includes('<option value="lovsang" selected>'),
            r.tekst.includes(`<option value="${KILDE}">`)], [200, true, true]);
        r = await ansatt.hent(LISTE);
        sjekk('den valgte kilden vises', [r.tekst.includes(`<option value="${KILDE}" selected>`),
            r.tekst.includes(nb['sangkilde.fra'].replace('{kilde}', prove.visningsnavn(KILDE)))], [true, true]);
        let rader = lesRader(r.tekst);
        sjekk('siden viser hva som skjer med hver sang', [r.status, rader.status], [200, {
            [K.ny]: 'ny', [K.utenAkkorder]: 'akkorder', [K.medAkkorder]: 'felt', [K.komplett]: 'har', [K.tvetydig]: 'tvetydig',
            [K.annenArtist]: 'ny', [K.arkivert]: 'akkorder', [K.samtidig]: 'ny' }]);
        sjekk('det som ikke kan legges inn, kan ikke velges', rader.stengt.sort(), [K.komplett, K.tvetydig].sort());
        sjekk('teksten om opphavsrett står på siden', r.tekst.includes(nb['sangkilde.opphavsrett']), true);
        const [[sjekket]] = await pool.query('SELECT sist_sjekket FROM sangkilder WHERE kilde = ?', [KILDE]);
        sjekk('når katalogen sist ble oppdatert, står som en dato', [r.tekst.includes('NaN'),
            r.tekst.includes(formaterDato(String(sjekket.sist_sjekket).slice(0, 10), (n) => n))], [false, true]);
        r = await ansatt.hent(`${LISTE}&tema=Jul`);
        sjekk('filter på tema', Object.keys(lesRader(r.tekst).status), [K.ny]);
        sjekk('medlem og ikke innlogget kommer ikke inn', [(await medlem.hent(SIDE)).status, (await lagOkt(basis).hent(SIDE)).status], [403, 302]);

        const alle = Object.values(K);
        r = await ansatt.post(SIDE, { kilde: KILDE, valgt: alle });
        sjekk('uten CSRF skjer ingenting', [r.status, await antall(A)], [302, 7]);

        const csrf = csrfFra((await ansatt.hent(LISTE)).tekst);
        r = await ansatt.post(SIDE, { csrf, kilde: KILDE, valgt: alle.filter((id) => id !== K.samtidig) });
        const sted = new URL(r.sted, basis);
        sjekk('resultatet: to nye, to fikk akkorder, én fikk mer, to hoppet over',
            [r.status, sted.searchParams.get('ny'), sted.searchParams.get('akkorder'), sted.searchParams.get('felt'), sted.searchParams.get('hoppet')],
            [302, '2', '2', '1', '2']);
        r = await ansatt.hent(sted.pathname + sted.search);
        sjekk('siden sier hva som skjedde', r.tekst.includes('class="melding"'), true);

        const [nye] = await pool.query('SELECT * FROM sanger WHERE tenant_id = ? AND kilde = ? ORDER BY id', [A.tenantId, KILDE]);
        const ny = nye.find((x) => x.tittel === `${ORD} Ny sang`);
        sjekk('ny sang med alt', ny && [ny.artist, ny.standard_toneart, ny.standard_tempo_bpm, ny.standard_taktart, ny.chordpro_tekst,
            inneholder(ny.notat, 'Ola Nordmann'), inneholder(ny.notat, 'Prøveforlaget'), inneholder(ny.notat, `https://www.lovsang.no/sang/${PREFIKS}${MERKE}-1`),
            ny.kilde_id, ny.opprettet_av],
        ['Prøvebandet', 'D', 76, '4/4', '{key: D}\n\n{comment: Vers 1}\n[D]Oppdiktet 1\n', true, true, true, `${PREFIKS}${MERKE}-1`, A.ansatt]);
        let s = await radFor(S.utenAkkorder);
        sjekk('sang uten akkorder får akkordarket, artisten og notatet', [s.chordpro_tekst, s.artist, Boolean(s.notat), s.kilde_id],
            ['{key: D}\n\n{comment: Vers 1}\n[D]Oppdiktet 2\n', 'Prøvebandet', true, `${PREFIKS}${MERKE}-2`]);
        s = await radFor(S.medAkkorder);
        sjekk('sang med akkorder beholder teksten og notatet, og får toneart, tempo og taktart',
            [s.chordpro_tekst, s.notat, s.artist, s.standard_toneart, s.standard_tempo_bpm, s.standard_taktart], ['[G]Egen tekst', 'Vårt notat', 'Prøvebandet', 'D', 76, '4/4']);
        const uendret = (navn) => radFor(S[navn]).then((x) => JSON.stringify(x) === JSON.stringify(fraFor[navn]));
        sjekk('komplett, tvetydige, annen artist og den andre organisasjonen er urørt',
            [await uendret('komplett'), await uendret('tvetydig1'), await uendret('tvetydig2'), await uendret('annenArtist'), await uendret('iB')],
            [true, true, true, true, true]);
        sjekk('annen artist ble en ny sang', nye.filter((x) => x.tittel === `${ORD} Annen artist`).length, 1);
        s = await radFor(S.arkivert);
        sjekk('arkivert sang får akkorder og er fortsatt arkivert, med samme tittel', [s && s.tittel, Boolean(s && s.arkivert), inneholder(s && s.chordpro_tekst, 'Oppdiktet 7')],
            [`${ORD} Arkivert`, true, true]);
        sjekk('den borte sangen ble ikke lagt inn', nye.some((x) => x.tittel.includes('Borte')), false);
        const [logg] = await pool.query('SELECT user_id, handling, verdier FROM aktivitetslogg WHERE tenant_id = ?', [A.tenantId]);
        sjekk('én linje i aktivitetsloggen', logg.map((l) => [l.user_id, l.handling, JSON.parse(l.verdier)]),
            [[A.ansatt, 'sang.importert', { kilde: prove.visningsnavn(KILDE), ny: 2, endret: 3 }]]);

        r = await ansatt.hent(LISTE);
        rader = lesRader(r.tekst);
        sjekk('etterpå har menigheten alt den valgte', Object.values(rader.status).filter((x) => x !== 'har').sort(), ['ny', 'tvetydig']);
        const forAntall = await antall(A);
        r = await ansatt.post(SIDE, { csrf, kilde: KILDE, valgt: alle.filter((id) => id !== K.samtidig) });
        const igjen = new URL(r.sted, basis).searchParams;
        sjekk('samme import igjen lager ingen kopier', [igjen.get('ny'), igjen.get('akkorder'), igjen.get('felt'), await antall(A)], ['0', '0', '0', forAntall]);

        const svar = await Promise.all([1, 2, 3].map(() => ansatt.post(SIDE, { csrf, kilde: KILDE, valgt: [K.samtidig] })));
        sjekk('tre samtidige importer av samme sang lager én', [svar.map((x) => x.status), await antall(A)], [[302, 302, 302], forAntall + 1]);

        r = await ansatt.post(SIDE, { csrf, kilde: KILDE });
        const ingen = new URL(r.sted, basis);
        sjekk('uten valgte sanger', [r.status, ingen.searchParams.get('ingen')], [302, '1']);
        sjekk('siden sier at ingen er valgt', (await ansatt.hent(ingen.pathname + ingen.search)).tekst.includes(nb['sangkilde.ingenValgt']), true);
        r = await ansatt.post(SIDE, { csrf, kilde: 'finnes-ikke', valgt: [K.ny] });
        sjekk('en kilde som ikke finnes, gjør ingenting', [r.status, await antall(A)], [302, forAntall + 1]);

        const bAdmin = await loggInn(basis, Bo, 'admin');
        const bCsrf = csrfFra((await bAdmin.hent(`${Bo.B}/admin-sanger/hent?kilde=${KILDE}&sok=${ORD}`)).tekst);
        await bAdmin.post(`${Bo.B}/admin-sanger/hent`, { csrf: bCsrf, kilde: KILDE, valgt: [K.ny, K.komplett] });
        s = await radFor(S.iB);
        sjekk('den andre organisasjonen fyller sin egen sang, og den første røres ikke',
            [inneholder(s && s.chordpro_tekst, 'Oppdiktet 1'), await antall(A), await antall(Bo)], [true, forAntall + 1, 2]);

        // ---- «Fyll ut sangene vi har»: bare sangene menigheten har, aldri nye ----
        await katalograd(10, 'Dobbel');
        await katalograd(11, 'Dobbel', { artist: 'Andrebandet' });
        const C = await lagOrganisasjon('c', [['admin', 'admin']]);
        const SC = {
            utenAkkorder: await sang(C, 'Uten akkorder', { chordproTekst: '{comment: Vers}\nBare vår tekst' }),
            medAkkorder: await sang(C, 'Med akkorder', { artist: 'Prøvebandet', chordproTekst: '[G]Egen tekst', notat: 'Vårt notat' }),
            komplett: await sang(C, 'Komplett', { artist: 'Prøvebandet', standardToneart: 'E', standardTempoBpm: 70, standardTaktart: '3/4',
                chordproTekst: '[E]Hel', notat: 'Ferdig' }),
            tvetydig1: await sang(C, 'Tvetydig'),
            tvetydig2: await sang(C, 'Tvetydig'),
            dobbel: await sang(C, 'Dobbel'),
        };
        const cFor = {};
        for (const [navn, id] of Object.entries(SC)) cFor[navn] = await radFor(id);
        const cUendret = (navn) => radFor(SC[navn]).then((x) => JSON.stringify(x) === JSON.stringify(cFor[navn]));
        const FYLL = `${C.B}/admin-sanger/hent/fyll-ut`;
        const cAdmin = await loggInn(basis, C, 'admin');
        r = await cAdmin.hent(`${C.B}/admin-sanger/hent?kilde=${KILDE}`);
        sjekk('siden tilbyr å fylle ut de to sangene som kan få mer (ikke de tvetydige, ikke den to sanger passer)',
            [r.tekst.includes(`action="${FYLL}"`), r.tekst.includes(nb['sangkilde.fyllUtTekst'].replace('{antall}', 2).replace('{kilde}', prove.visningsnavn(KILDE)))],
            [true, true]);
        const cCsrf = csrfFra(r.tekst);
        const [aFor, boFor] = [await antall(A), await antall(Bo)];
        r = await cAdmin.post(FYLL, { kilde: KILDE });
        sjekk('utfylling uten CSRF gjør ingenting', [r.status, await cUendret('utenAkkorder'), await cUendret('medAkkorder')], [302, true, true]);
        sjekk('medlem kan ikke fylle ut', (await medlem.post(`${SIDE}/fyll-ut`, { csrf, kilde: KILDE })).status, 403);

        r = await cAdmin.post(FYLL, { csrf: cCsrf, kilde: KILDE });
        const fylt = new URL(r.sted, basis);
        sjekk('utfyllingen: én fikk akkorder, én fikk mer, én hoppet over fordi to sanger passer',
            [r.status, fylt.pathname, fylt.searchParams.get('fylt'), fylt.searchParams.get('akkorder'), fylt.searchParams.get('felt'), fylt.searchParams.get('hoppet')],
            [302, `${C.B}/admin-sanger/hent`, '1', '1', '1', '1']);
        sjekk('ingen nye sanger, og de andre organisasjonene er urørt', [await antall(C), await antall(A), await antall(Bo)], [6, aFor, boFor]);
        s = await radFor(SC.utenAkkorder);
        sjekk('sangen uten akkorder fikk akkordarket, artisten, notatet og koblingen', [s.chordpro_tekst, s.artist, inneholder(s.notat, 'Ola Nordmann'), s.kilde_id],
            ['{key: D}\n\n{comment: Vers 1}\n[D]Oppdiktet 2\n', 'Prøvebandet', true, `${PREFIKS}${MERKE}-2`]);
        s = await radFor(SC.medAkkorder);
        sjekk('sangen med akkorder beholdt teksten og notatet, og fikk toneart, tempo og taktart',
            [s.chordpro_tekst, s.notat, s.standard_toneart, s.standard_tempo_bpm, s.standard_taktart], ['[G]Egen tekst', 'Vårt notat', 'D', 76, '4/4']);
        sjekk('komplett, tvetydige og den to sanger passer, er urørt',
            [await cUendret('komplett'), await cUendret('tvetydig1'), await cUendret('tvetydig2'), await cUendret('dobbel')], [true, true, true, true]);
        const [cLogg] = await pool.query('SELECT user_id, handling, verdier FROM aktivitetslogg WHERE tenant_id = ?', [C.tenantId]);
        sjekk('utfyllingen står i aktivitetsloggen', cLogg.map((l) => [l.user_id, l.handling, JSON.parse(l.verdier)]),
            [[C.admin, 'sang.importert', { kilde: prove.visningsnavn(KILDE), ny: 0, endret: 2 }]]);
        r = await cAdmin.hent(fylt.pathname + fylt.search);
        sjekk('siden sier hva som ble fylt ut, og har ikke knappen lenger',
            [r.tekst.includes(nb['sangkilde.fyltUt'].replace('{akkorder}', 1).replace('{felt}', 1)), r.tekst.includes(`action="${FYLL}"`)], [true, false]);
        r = await cAdmin.post(FYLL, { csrf: cCsrf, kilde: KILDE });
        const igjenFylt = new URL(r.sted, basis).searchParams;
        sjekk('utfylling igjen endrer ingenting', [igjenFylt.get('akkorder'), igjenFylt.get('felt'), await antall(C)], ['0', '0', 6]);

        await pool.query('UPDATE tenants SET demo_utloper = NOW() + INTERVAL 1 DAY WHERE id = ?', [A.tenantId]);
        try {
            r = await admin.hent(`${A.B}/admin-sanger`);
            sjekk('i en demo: ingen lenke, og siden er stengt', [r.status, r.tekst.includes(SIDE), (await admin.hent(SIDE)).status], [200, false, 403]);
            sjekk('i en demo: utfyllingen er stengt', (await admin.post(`${SIDE}/fyll-ut`, { kilde: KILDE })).status, 403);
        } finally {
            await pool.query('UPDATE tenants SET demo_utloper = NULL WHERE id = ?', [A.tenantId]);
        }
        await server.stopp();

        server = await startServer({ SANGKILDER_AV: 'lovsang' });
        const avAdmin = await loggInn(server.basis, A, 'admin');
        r = await avAdmin.hent(`${A.B}/admin-sanger`);
        sjekk('SANGKILDER_AV: ingen lenke, og siden og lagringen finnes ikke',
            [r.status, r.tekst.includes(SIDE), (await avAdmin.hent(SIDE)).status, (await avAdmin.post(SIDE, { csrf, kilde: 'lovsang', valgt: [K.ny] })).status,
                (await avAdmin.post(`${SIDE}/fyll-ut`, { csrf, kilde: KILDE })).status],
            [200, false, 404, 404, 404]);
    } finally {
        await server.stopp();
    }
}

async function main() {
    leseren();
    await hentSangen();
    await ryddBort();
    try {
        await katalogen();
        await importen();
    } finally {
        await ryddBort();
    }
    return oppsummer();
}

main().then((kode) => process.exit(kode), (feil) => {
    console.error(feil);
    process.exit(1);
});

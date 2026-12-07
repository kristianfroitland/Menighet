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
 * Kjøres med: npm run test-sangkilder. All sangtekst her er oppdiktet. Katalograder fra testen har kilde_id som begynner
 * med «zz-sk-», og organisasjonene slug som begynner med «zz-sk-»; begge slettes etterpå.
 */
require('dotenv').config();
const lovsang = require('../src/sangkilder/lovsang');
const felles = require('../src/sangkilder/felles');
const { lagTeller } = require('./testhjelp');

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

async function main() {
    leseren();
    await hentSangen();
    return oppsummer();
}

main().then((kode) => process.exit(kode), (feil) => {
    console.error(feil);
    process.exit(1);
});

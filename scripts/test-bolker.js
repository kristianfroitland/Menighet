#!/usr/bin/env node
/**
 * Bolker i kjøreplanen (v1.104): den rene logikken i src/bolker.js. Ingen database, ingen server.
 *
 * En bolk er et punkt med type 'bolk'; punktene inni har `bolkId`. Rekkefølgen, hva som kjøres live, tiden og hvem som
 * får endre står her ÉN gang, så resten av appen bare kaller funksjonene.
 */
const { lagTeller } = require('./testhjelp');
const bolker = require('../src/bolker');

const { sjekk, overskrift, oppsummer } = lagTeller();

// A, bolk B (15 min), C i B (5), D, E i B (7). Lagret rekkefølge: A, B, C, D, E.
const A = { id: 1, type: 'tale', bolkId: null, tittel: 'Velkommen', varighetMin: 3 };
const B = { id: 2, type: 'bolk', bolkId: null, tittel: 'Lovsang', varighetMin: 15, lovsangFyller: true };
const C = { id: 3, type: 'sang', bolkId: 2, tittel: 'Store Gud', varighetMin: 5 };
const D = { id: 4, type: 'tale', bolkId: null, tittel: 'Tale', varighetMin: 20 };
const E = { id: 5, type: 'sang', bolkId: 2, tittel: 'Hosianna', varighetMin: 7 };
const liste = [A, B, C, D, E];
const ider = (punkter) => punkter.map((p) => p.id);

overskrift('Rekkefølgen');
sjekk('punktene i en bolk står rett etter bolken', bolker.ordne(liste), [1, 2, 3, 5, 4]);
sjekk('en liste i riktig orden er uendret', bolker.ordne([A, B, C, E, D]), [1, 2, 3, 5, 4]);
{
    const tilTale = { id: 6, type: 'sang', bolkId: 4, tittel: 'Peker på en tale', varighetMin: 4 };
    const nestet = { id: 7, type: 'bolk', bolkId: 2, tittel: 'Bolk i bolk', varighetMin: 5 };
    const iNestet = { id: 8, type: 'sang', bolkId: 7, tittel: 'I bolken i bolken', varighetMin: 2 };
    const borte = { id: 9, type: 'sang', bolkId: 99, tittel: 'Bolken finnes ikke', varighetMin: 2 };
    const rar = [A, tilTale, B, C, nestet, iNestet, D, borte];
    sjekk('et punkt som peker på en ikke-bolk, en bolk i en bolk eller en bolk som ikke finnes, står øverst',
        bolker.ordne(rar), [1, 6, 2, 3, 7, 8, 4, 9]);
    sjekk('foreldreloseIder gir nøyaktig dem', bolker.foreldreloseIder(rar).sort((a, b) => a - b), [6, 7, 9]);
    sjekk('en bolk i en bolk er selv en bolk øverst, med sitt innhold', bolker.ordne([nestet, iNestet, A]), [7, 8, 1]);
}
sjekk('ingen foreldreløse i en riktig liste', bolker.foreldreloseIder(liste), []);
sjekk('ordne muterer ikke', (() => { const kopi = JSON.stringify(liste); bolker.ordne(liste); return JSON.stringify(liste) === kopi; })(), true);

overskrift('Det som kjøres live');
{
    const kj = bolker.kjorbare(bolker.ordne(liste).map((id) => liste.find((p) => p.id === id)));
    sjekk('bolken med innhold er tatt ut, punktene inni står', ider(kj), [1, 3, 5, 4]);
    sjekk('første punkt i bolken vet hvor det står', kj[1].bolk, { id: 2, tittel: 'Lovsang', nr: 1, antall: 2 });
    sjekk('andre punkt i bolken', kj[2].bolk, { id: 2, tittel: 'Lovsang', nr: 2, antall: 2 });
    sjekk('et punkt utenfor har ingen bolk', kj[0].bolk === undefined && kj[3].bolk === undefined, true);
    const tom = { id: 10, type: 'bolk', bolkId: null, tittel: 'Bønn', varighetMin: 10 };
    const kjTom = bolker.kjorbare([A, tom, D]);
    sjekk('en tom bolk kjøres som ett punkt', ider(kjTom), [1, 10, 4]);
    sjekk('en tom bolk har ingen bolk over seg', kjTom[1].bolk, undefined);
    sjekk('kjorbare muterer ikke', C.bolk, undefined);
    // Det aktive punktet er en bolk som har fått innhold mens den gikk (Review Focus 2): den står foran sitt første punkt.
    const ordnet = [A, B, C, E, D];
    sjekk('aktivBolk: en bolk med innhold gir bolken og id-en til det første punktet inni', bolker.aktivBolk(ordnet, 2), { bolk: B, forsteId: 3 });
    sjekk('aktivBolk: også når id-en er tekst', bolker.aktivBolk(ordnet, '2'), { bolk: B, forsteId: 3 });
    sjekk('aktivBolk: et vanlig punkt, en tom bolk, en ukjent id og ingen gir null',
        [bolker.aktivBolk(ordnet, 3), bolker.aktivBolk([A, tom, D], 10), bolker.aktivBolk(ordnet, 77), bolker.aktivBolk(ordnet, null)], [null, null, null, null]);
}

overskrift('Tiden');
{
    const beriket = bolker.berik([A, B, C, E, D]);
    sjekk('bolken får antall og minutter', beriket[1].innhold, { antall: 2, minutter: 12 });
    sjekk('et vanlig punkt får ingen innhold', beriket[0].innhold, undefined);
    sjekk('berik muterer ikke', B.innhold, undefined);
    const tom = { id: 10, type: 'bolk', bolkId: null, tittel: 'Bønn', varighetMin: 10 };
    sjekk('en tom bolk har 0 punkter og 0 minutter', bolker.berik([tom])[0].innhold, { antall: 0, minutter: 0 });
    sjekk('summen teller sangene i bolken, ikke bolkens egne 15', bolker.minutter([A, B, C, E, D]), 3 + 5 + 7 + 20);
    sjekk('en tom bolk teller sin egen tid', bolker.minutter([A, tom, D]), 3 + 10 + 20);
    sjekk('uten varighet teller 0', bolker.minutter([{ id: 1, type: 'tale', bolkId: null, varighetMin: null }]), 0);
}

overskrift('Dra og slipp');
{
    const ordnet = [A, B, C, E, D];
    sjekk('snu øverste nivå: bolken tar med seg innholdet', bolker.nyRekkefolge(ordnet, [4, 2, 1]), [4, 2, 3, 5, 1]);
    sjekk('snu punktene i bolken', bolker.nyRekkefolge(ordnet, [5, 3]), [1, 2, 5, 3, 4]);
    sjekk('blandede nivåer gir null', bolker.nyRekkefolge(ordnet, [1, 3]), null);
    const B2 = { id: 11, type: 'bolk', bolkId: null, tittel: 'Bolk 2', varighetMin: 5 };
    const F = { id: 12, type: 'sang', bolkId: 11, tittel: 'F', varighetMin: 3 };
    sjekk('punkter fra to bolker gir null', bolker.nyRekkefolge([...ordnet, B2, F], [3, 12]), null);
    sjekk('ingen kjente id-er gir null', bolker.nyRekkefolge(ordnet, [77, 78]), null);
    sjekk('søsken som mangler, står bakerst', bolker.nyRekkefolge(ordnet, [4]), [4, 1, 2, 3, 5]);
    sjekk('ukjente id-er hoppes over', bolker.nyRekkefolge(ordnet, [77, 5, 3]), [1, 2, 5, 3, 4]);
}

overskrift('Flytt opp og ned');
{
    const ordnet = [A, B, C, E, D];
    sjekk('A ned over bolken: bolken først, A etter innholdet', bolker.flytt(ordnet, 1, 'ned'), [2, 3, 5, 1, 4]);
    sjekk('talen opp over bolken: bolken flyttes med innholdet', bolker.flytt(ordnet, 4, 'opp'), [1, 4, 2, 3, 5]);
    sjekk('bolken ned', bolker.flytt(ordnet, 2, 'ned'), [1, 4, 2, 3, 5]);
    sjekk('første punkt i bolken opp gir null', bolker.flytt(ordnet, 3, 'opp'), null);
    sjekk('siste punkt i bolken ned gir null', bolker.flytt(ordnet, 5, 'ned'), null);
    sjekk('punkt i bolken ned', bolker.flytt(ordnet, 3, 'ned'), [1, 2, 5, 3, 4]);
    sjekk('ukjent id gir null', bolker.flytt(ordnet, 77, 'ned'), null);
    sjekk('ukjent retning gir null', bolker.flytt(ordnet, 1, 'sidelengs'), null);
}

overskrift('Kopiering og sletting');
sjekk('forelderIndekser peker på bolken i samme liste', bolker.forelderIndekser([A, B, C, E, D]), [null, null, 1, 1, null]);
sjekk('forelderIndekser: en bolk som ikke er med, gir null', bolker.forelderIndekser([A, C, D]), [null, null, null]);
sjekk('medInnhold for en bolk', ider(bolker.medInnhold([A, B, C, E, D], 2)), [2, 3, 5]);
sjekk('medInnhold for et vanlig punkt', ider(bolker.medInnhold([A, B, C, E, D], 4)), [4]);
sjekk('medInnhold for en ukjent id', bolker.medInnhold([A, B, C, E, D], 77), []);

overskrift('Hvem får endre');
const vanligBolk = { id: 20, type: 'bolk', bolkId: null, tittel: 'Nattverd', lovsangFyller: false };
sjekk('møteleder får endre en vanlig bolk', bolker.kanEndre({ rolle: 'moteleder', lovsang: false }, vanligBolk), true);
sjekk('admin og ansatt får', [bolker.kanEndre({ rolle: 'admin' }, vanligBolk), bolker.kanEndre({ rolle: 'ansatt' }, vanligBolk)], [true, true]);
sjekk('et medlem uten Lovsang får ikke en lovsangsbolk', bolker.kanEndre({ rolle: 'member', lovsang: false }, B), false);
sjekk('et medlem med Lovsang får en lovsangsbolk', bolker.kanEndre({ rolle: 'member', lovsang: true }, B), true);
sjekk('Lovsang får ikke en vanlig bolk', bolker.kanEndre({ rolle: 'member', lovsang: true }, vanligBolk), false);
sjekk('Lovsang får ikke et vanlig punkt merket som lovsang', bolker.kanEndre({ rolle: 'member', lovsang: true }, { ...C, lovsangFyller: true }), false);
sjekk('uten bolk: nei for Lovsang', bolker.kanEndre({ rolle: 'member', lovsang: true }, null), false);
sjekk('REDIGERERE', bolker.REDIGERERE, ['admin', 'ansatt', 'moteleder']);

process.exit(oppsummer());

#!/usr/bin/env node
/**
 * Notater uten nett (v1.107): den rene logikken i src/utenNett.js. Ingen database, ingen server.
 *
 * `tilData` er det enheten får lagret om et møte (en hviteliste, aldri hele møteobjektet), `slaSammen` er regelen når et
 * notat skrevet uten nett kommer tilbake, og `formaterSkrevet` er tidspunktet i linja «Skrevet uten nett …».
 */
const { lagTeller } = require('./testhjelp');
const { tilData, slaSammen, formaterSkrevet } = require('../src/utenNett');
const planUtkast = require('../src/planUtkast');

const { sjekk, overskrift, oppsummer } = lagTeller();

overskrift('Sammenslåingen');
sjekk('uendret på serveren: den nye teksten', slaSammen({ naa: 'a', fra: 'a', ny: 'b', overskrift: 'H:' }), { tekst: 'b', slattSammen: false });
sjekk('samme tekst begge steder: ingen endring', slaSammen({ naa: 'b', fra: 'a', ny: 'b', overskrift: 'H:' }), { tekst: 'b', slattSammen: false });
sjekk('endret på serveren: begge, serverens først', slaSammen({ naa: 'telefon', fra: '', ny: 'ipad', overskrift: 'H:' }), { tekst: 'telefon\n\nH:\nipad', slattSammen: true });
sjekk('slettet uten nett, men endret på serveren: serverens står', slaSammen({ naa: 'telefon', fra: 'gammel', ny: '', overskrift: 'H:' }), { tekst: 'telefon', slattSammen: true });
sjekk('slettet uten nett, uendret på serveren: tomt', slaSammen({ naa: 'gammel', fra: 'gammel', ny: '', overskrift: 'H:' }), { tekst: '', slattSammen: false });
sjekk('mellomrom rundt teller ikke som endring', slaSammen({ naa: ' a\n', fra: 'a', ny: 'b', overskrift: 'H:' }).slattSammen, false);
sjekk('slettet på serveren, nytt uten nett: bare det nye', slaSammen({ naa: '', fra: 'gammel', ny: 'ny', overskrift: 'H:' }), { tekst: 'ny', slattSammen: false });
sjekk('udefinerte verdier regnes som tomme', slaSammen({ naa: undefined, fra: null, ny: 'x', overskrift: 'H:' }), { tekst: 'x', slattSammen: false });

overskrift('Møtet til enheten');
const t = (nokkel) => `«${nokkel}»`;
// Møtet kl. 11:00: Velkomst 5 min, bolken Lovsang (15 min) med Sang A 4 og Sang B 6 inni, og Kunngjøring uten varighet.
// Øvelsen kl. 09:00 med Lydsjekk 15 min. Formen er den fra tilMoteObjekt.
const punkt = (id, tittel, type, varighetMin, bolkId = null, ekstra = {}) => ({
    id, tittel, type, varighetMin, bolkId, notat: '', toneart: '', artist: 'Ikke med', ccliNummer: '123', chordproTekst: '[C]hemmelig',
    rolleIder: [4], egenToneart: '', sangId: null, lovsangFyller: false, erOvelse: false, ...ekstra,
});
const mote = {
    id: 7, dato: '2026-12-20', tid: '11:00', tittel: 'Gudstjeneste', notat: 'Kom tidlig', planPublisert: true,
    aktivtPunktId: 3, sceneBeskjed: { tekst: 'hemmelig beskjed' }, serieId: 2,
    kjoreplan: [
        punkt(1, 'Velkomst', 'tale', 5, null, { notat: 'Mikrofon 1' }),
        punkt(2, 'Lovsang', 'bolk', 15, null, { lovsangFyller: true }),
        punkt(3, 'Sang A', 'sang', 4, 2, { toneart: 'G' }),
        punkt(4, 'Sang B', 'sang', 6, 2),
        punkt(5, 'Kunngjøring', 'annet', null),
    ],
    ovelse: { dato: '2026-12-20', tid: '09:00', punkter: [punkt(9, 'Lydsjekk', 'annet', 15, null, { erOvelse: true })] },
    tildelinger: [{ id: 1, roleId: 4, userId: 3, svar: 'ja', svarNotat: 'syk' }],
    epost: 'kari@example.com', telefon: '99999999',
};
const notater = {
    mineNotater: { 1: 'Ton ned musikken', 3: 'Mikrofon 3 på' },
    mittMoteNotat: 'Batterier i kofferten',
    delteNotater: { 1: [{ navn: 'Ola', notat: 'Lys på' }] },
    egneMedDeling: {
        perPunkt: { 1: { notat: 'Ton ned musikken', alle: false, rolleIder: [4], rolleNavn: ['Lyd'] }, 3: { notat: 'Mikrofon 3 på', alle: true, rolleIder: [], rolleNavn: [] } },
        husket: { alle: false, rolleIder: [4], rolleNavn: ['Lyd'] },
    },
};
const data = tilData(mote, { base: '/t/x', t, ...notater });
sjekk('punktene i rekkefølge, med bolkId og klokkeslett fra punktTider', data.punkter.map((p) => [p.tittel, p.bolkId, p.start]),
    [['Velkomst', null, '11:00'], ['Lovsang', null, '11:05'], ['Sang A', 2, '11:05'], ['Sang B', 2, '11:09'], ['Kunngjøring', null, '11:15']]);
sjekk('øvelsen med egne klokkeslett', data.ovelse.punkter.map((p) => [p.tittel, p.start]), [['Lydsjekk', '09:00']]);
sjekk('øvelsens dato og tid', [data.ovelse.dato, data.ovelse.tid], ['2026-12-20', '09:00']);
sjekk('adressen og informasjonen', [data.adresse, data.info], ['/t/x/mote/7', 'Kom tidlig']);
sjekk('møtets egne felt', [data.id, data.tittel, data.dato, data.tid, data.planSkjult], [7, 'Gudstjeneste', '2026-12-20', '11:00', false]);
sjekk('punktets felt, typenavnet fra t', data.punkter[2], { id: 3, tittel: 'Sang A', type: 'sang', typeNavn: '«type.sang»', start: '11:05', varighetMin: 4, notat: '', toneart: 'G', bolkId: 2 });
sjekk('punktets notat fra kjøreplanen', data.punkter[0].notat, 'Mikrofon 1');
sjekk('et punkt uten varighet har null', data.punkter[4].varighetMin, null);
sjekk('notatene står som de ble gitt', [data.mineNotater, data.mittMoteNotat, data.delteNotater], [notater.mineNotater, notater.mittMoteNotat, notater.delteNotater]);
sjekk('ingen e-post, telefon eller tildelinger i dataene', /@|telefon|tildelinger|epost/.test(JSON.stringify(data)), false);
sjekk('ingen sangtekst, CCLI, artist, scenebeskjed eller svar', /hemmelig|123|Ikke med|syk|rolleIder|aktivtPunkt/.test(JSON.stringify(data)), false);
sjekk('feltene er en hviteliste', Object.keys(data).sort(),
    ['adresse', 'dato', 'deling', 'delteNotater', 'husketDeling', 'id', 'info', 'mineNotater', 'mittMoteNotat', 'ovelse', 'planSkjult', 'punkter', 'tid', 'tittel']);
sjekk('hvem egne notater deles med, med rollenes navn (ikke id-ene)', data.deling, { 1: { alle: false, roller: ['Lyd'] }, 3: { alle: true, roller: [] } });
sjekk('...og delingen et nytt notat får (det huskede valget)', data.husketDeling, { alle: false, roller: ['Lyd'] });
sjekk('uten øvelse: null', tilData({ ...mote, ovelse: null }, { base: '', t }).ovelse, null);
sjekk('uten notater: tomme', (() => { const d = tilData(mote, { base: '', t }); return [d.mineNotater, d.mittMoteNotat, d.delteNotater, d.deling, d.husketDeling]; })(),
    [{}, '', {}, {}, { alle: false, roller: [] }]);
sjekk('uten varigheter: ingen klokkeslett', tilData({ ...mote, kjoreplan: [punkt(1, 'A', 'tale', null)] }, { base: '', t }).punkter[0].start, null);
{
    const skjult = tilData(planUtkast.forLeser({ ...mote, planPublisert: false }, 'member'), { base: '/t/x', t, ...notater });
    sjekk('skjult plan: ingen punkter, ingen øvelse, ingen notater',
        [skjult.punkter, skjult.ovelse, skjult.mineNotater, skjult.mittMoteNotat, skjult.delteNotater, skjult.deling], [[], null, {}, '', {}, {}]);
    sjekk('skjult plan: merket, med møtet og informasjonen', [skjult.planSkjult, skjult.tittel, skjult.info], [true, 'Gudstjeneste', 'Kom tidlig']);
    sjekk('skjult plan: ingen punkttittel i dataene', /Velkomst|Lovsang|Lydsjekk|Ton ned|Batterier|Lys på/.test(JSON.stringify(skjult)), false);
}

overskrift('Tidspunktet');
sjekk('formaterSkrevet bruker norsk tid', /18[:.]40/.test(formaterSkrevet(Date.UTC(2026, 11, 15, 17, 40), 'nb')), true);
sjekk('formaterSkrevet om sommeren', /19[:.]40/.test(formaterSkrevet(Date.UTC(2026, 6, 15, 17, 40), 'nb')), true);
sjekk('formaterSkrevet har dagen', formaterSkrevet(Date.UTC(2026, 11, 15, 17, 40), 'nb').includes('15'), true);
sjekk('formaterSkrevet på engelsk har måneden på engelsk', /Dec/.test(formaterSkrevet(Date.UTC(2026, 11, 15, 17, 40), 'en')), true);
sjekk('formaterSkrevet med et ugyldig tidspunkt gir likevel tekst', typeof formaterSkrevet(NaN, 'nb') === 'string' && formaterSkrevet(NaN, 'nb').length > 0, true);
sjekk('formaterSkrevet med et ukjent språk kaster ikke', typeof formaterSkrevet(0, 'xx-ugyldig!!'), 'string');

process.exit(oppsummer());

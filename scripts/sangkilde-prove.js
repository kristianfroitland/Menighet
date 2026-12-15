/**
 * Bare for test-sangkilder: legger en oppdiktet sangkilde til i src/sangkilder, så importtesten kan legge sangene sine i
 * den felles katalogen (`sangkatalog`) under sitt EGET kildenavn, aldri under «lovsang».
 *
 * Hvorfor (15. des 2026): testen la sangene sine under «lovsang». En utviklingsserver mot samme database tok en runde for
 * lovsang.no midt i testen, og runden begynner med `merkBorte('lovsang', <id-ene i sitemap>)`, som merker ALT annet under
 * «lovsang» som borte, også testens sanger. Importen leser bare det som ikke er borte, så testen krasjet. En egen kilde
 * rører ingen runde for en ekte kilde, og testen trenger ikke røre lovsang.no sin status i `sangkilder` heller.
 *
 * Lastes i testens server med `startServer(env, { forhand: [denne fila] })` (`node --require`), med kildens navn i
 * `SANGKILDE_PROVE`. Navnet må begynne med «zz-sk-», som testens andre rader, så ryddingen tar alt kilden har lagt igjen.
 * Kilden henter aldri noe (`liste` og `hentSang` kaster), så selv en bakgrunnsjobb som kjørte, ville ikke gått på nett.
 * Testen leser `visningsnavn` herfra, så den kan sjekke at aktivitetsloggen har visningsnavnet og ikke navnet.
 */
const visningsnavn = (navn) => `Prøvekilden ${navn}`;

const navn = process.env.SANGKILDE_PROVE;
if (navn) {
    if (!/^zz-sk-[a-z0-9-]{1,40}$/.test(navn)) throw new Error(`SANGKILDE_PROVE er ikke et testnavn (zz-sk-…): ${navn}`);
    const nekt = async () => {
        throw new Error('prøvekilden henter ingenting');
    };
    require('../src/sangkilder').KILDER.push({ navn, visningsnavn: visningsnavn(navn), nettsted: 'https://example.invalid/', liste: nekt, hentSang: nekt });
}

module.exports = { visningsnavn };

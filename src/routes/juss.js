/**
 * Personvernerklæringen, vilkårene og databehandleravtalen som sider (v1.90, src/juss.js):
 * /personvern, /vilkar og /databehandleravtale på norsk, /privacy, /terms og /dpa på engelsk.
 *
 * Bare på installasjonens EGEN adresse, som salgssiden: sidene er Showflows, og skal ikke vises på en
 * menighets eget domene som om de var menighetens. Derfor `if (req.tenant) return next()`.
 *
 * Et dokument som ikke er publisert, finnes ikke for besøkende (404, som en hvilken som helst ukjent adresse).
 * Master-admin ser utkastet på den samme adressen, merket som utkast og uten å kunne indekseres.
 */
const { lagRouter } = require('../ruter');
const { config } = require('../config');
const { grunnUrlFraForesporsel } = require('../helpers');
const { revaliderMasterAdmin } = require('../middleware/tenant');
const { TEKSTER } = require('../salgstekst');
const juss = require('../juss');

const router = lagRouter();

function vis(nokkel, sprak) {
    return async (req, res, next) => {
        if (req.tenant) return next();
        const dok = juss.les(nokkel, sprak);
        if (!dok) return next();
        const forhandsvisning = !dok.publisert && (await revaliderMasterAdmin(req));
        if (!dok.publisert && !forhandsvisning) return next();

        // Master-admin ser også utkastene til de andre dokumentene; besøkende bare de som er publisert.
        const synlig = (d) => d && (d.publisert || forhandsvisning);
        const annetSprak = sprak === 'nb' ? 'en' : 'nb';
        const paaAnnet = juss.les(nokkel, annetSprak);
        const s = TEKSTER[sprak];
        const base = (config.baseUrlOverride || grunnUrlFraForesporsel(req)).replace(/\/$/, '');
        if (forhandsvisning) res.set('X-Robots-Tag', 'noindex');
        res.render('juss', {
            s,
            sprak,
            dok,
            forhandsvisning,
            versjonstekst: s.juss.versjon.replace('{versjon}', dok.versjon).replace('{dato}', juss.datoTekst(dok.gjelderFra, sprak) || s.juss.ikkeSatt),
            hjem: sprak === 'nb' ? '/no' : '/',
            kanonisk: `${base}${dok.sti}`,
            annenSti: synlig(paaAnnet) ? paaAnnet.sti : null,
            annetSprak,
            andre: juss.DOKUMENTER.filter((d) => d.nokkel !== nokkel).map((d) => juss.les(d.nokkel, sprak)).filter(synlig)
                .map((d) => ({ nokkel: d.nokkel, href: d.sti })),
        });
    };
}

for (const dok of juss.DOKUMENTER) {
    for (const sprak of juss.SPRAK) router.get(dok.sti[sprak], vis(dok.nokkel, sprak));
}

module.exports = router;

const { lagRouter } = require('../ruter');
const { sjekkCsrf } = require('../auth');
const { kreverInnlogget } = require('../middleware/tenant');
const { harModul } = require('../moduler');
const { innenfor } = require('../ratelimit');
const feillogg = require('../feillogg');

const router = lagRouter();
const SIDER = {
    chatInnboks: 'chat',
    chatSamtale: 'chat',
    moteStand: 'sanger',
    moteStandPresentasjon: 'sanger',
    notestativListe: 'sanger',
    notestativSang: 'sanger',
};
const FEILTYPER = new Set(['Error', 'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError', 'URIError', 'EvalError', 'AggregateError']);
const FILER = new Set([
    '', '/handlinger.js', '/akkordteori.js', '/akkorddiagrammer.js', '/akkordark.js',
    '/omtale.js', '/samtale.js', '/nativepush.js', '/intercom/klient.js', '/intercom/side.js', '/sanntid.js',
]);

function kontrollerSkjema(req, res, next) {
    if (!req.is('application/json') || typeof req.body?.csrf !== 'string' || !sjekkCsrf(req)) return res.sendStatus(403);
    const { side, hendelse, type, fil, linje, kolonne } = req.body;
    if (typeof side !== 'string' || !Object.hasOwn(SIDER, side) || !harModul(req.tenant, SIDER[side])) return res.sendStatus(404);
    if (!['feil', 'promise'].includes(hendelse) || !FEILTYPER.has(type) || !FILER.has(fil)
        || !Number.isInteger(linje) || linje < 1 || linje > 100000
        || !Number.isInteger(kolonne) || kolonne < 0 || kolonne > 100000) return res.sendStatus(400);
    next();
}

router.post('/', kontrollerSkjema, kreverInnlogget, async (req, res) => {
    const bruker = res.locals.session.user;
    const tenantId = req.tenant.id;
    if (!bruker || !await innenfor(`nettleserfeil:bruker:${bruker.id}`, 8, 60000)
        || !await innenfor(`nettleserfeil:organisasjon:${tenantId}`, 30, 60000)) return res.sendStatus(429);
    const { side, hendelse, type, fil, linje, kolonne } = req.body;
    const sted = fil || `${side} (HTML)`;
    feillogg.registrer({
        kilde: 'nettleser',
        tekst: `${type} · ${hendelse === 'promise' ? 'Promise' : 'JavaScript'} · ${sted}:${linje}:${kolonne}`,
        gruppering: `${linje}:${kolonne}`,
        req: { tenant: req.tenant },
    });
    res.sendStatus(204);
});

module.exports = router;

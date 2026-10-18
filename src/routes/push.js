const { lagRouter } = require('../ruter');
const router = lagRouter();

const push = require('../push');
const { sjekkCsrf } = require('../auth');
const { kreverInnlogget } = require('../middleware/tenant');

/**
 * Registrering av enheter for push-varsler.
 *
 * Én rad per enhet, ikke per bruker — se migrering 039.
 */
router.use(kreverInnlogget);

router.post('/abonner', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ feil: 'csrf' });
    if (!push.erPaa()) return res.status(503).json({ feil: 'av' });

    const bruker = res.locals.session.user;
    const ok = await push.abonner(
        req.tenant.id, bruker.id, req.body.abonnement,
        // Kun til feilsøking når én bestemt telefon ikke får varsler.
        (req.get('user-agent') || '').slice(0, 120)
    );
    if (!ok) return res.status(400).json({ feil: 'ugyldig' });

    // Bekreft med en gang, slik at brukeren SER at det virker i stedet for å
    // måtte tro på det til noe skjer neste søndag.
    const t = res.locals.t;
    push.send(req.tenant.id, [bruker.id], {
        tittel: t('push.velkomstTittel'),
        tekst: t('push.velkomstTekst'),
        lenke: `${req.tenant.basePath}/`,
    }).catch(() => {});

    res.json({ ok: true });
});

/**
 * Registrering fra den nedlastbare appen.
 *
 * Appen laster nettstedet i en webview og deler derfor informasjonskapsler med
 * det — kallet er allerede innlogget, og trenger ingen egen autentisering.
 */
router.post('/native', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ feil: 'csrf' });

    const bruker = res.locals.session.user;
    const ok = await push.abonnerNative(
        req.tenant.id, bruker.id, req.body.token, req.body.plattform,
        (req.get('user-agent') || '').slice(0, 120)
    );
    if (!ok) return res.status(400).json({ feil: 'ugyldig' });

    const t = res.locals.t;
    push.send(req.tenant.id, [bruker.id], {
        tittel: t('push.velkomstTittel'),
        tekst: t('push.velkomstTekst'),
        lenke: `${req.tenant.basePath}/`,
    }).catch(() => {});

    res.json({ ok: true });
});

router.post('/native/avslutt', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ feil: 'csrf' });
    await push.avsluttNative(req.body.token);
    res.json({ ok: true });
});

router.post('/avslutt', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ feil: 'csrf' });
    await push.avslutt(req.body.endpoint);
    res.json({ ok: true });
});

module.exports = router;

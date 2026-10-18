const bcrypt = require('bcryptjs');
const { lagRouter } = require('../ruter');
const router = lagRouter();

const usersRepo = require('../repos/users');
const tofaktor = require('../tofaktor');
const { innloggingsUrl } = require('../oauth');

router.get('/:token', async (req, res) => {
    const bruker = await usersRepo.finnVedInviteToken(req.params.token);
    if (!bruker || bruker.tenant_id !== req.tenant.id) {
        return res.status(404).render('inviteAccept', { gyldig: false, feil: '' });
    }

    res.render('inviteAccept', {
        gyldig: true,
        bruker,
        token: req.params.token,
        feil: '',
        googleUrl: req.tenant.sso.google.aktivert ? innloggingsUrl(req, req.tenant, 'google') : null,
        msUrl: req.tenant.sso.microsoft.aktivert ? innloggingsUrl(req, req.tenant, 'microsoft') : null,
    });
});

router.post('/:token', async (req, res) => {
    const bruker = await usersRepo.finnVedInviteToken(req.params.token);
    if (!bruker || bruker.tenant_id !== req.tenant.id) {
        return res.status(404).render('inviteAccept', { gyldig: false, feil: '' });
    }

    const passord = req.body.passord || '';
    const passordGjenta = req.body.passordGjenta || '';

    if (passord.length < 8) {
        return res.render('inviteAccept', {
            gyldig: true,
            bruker,
            token: req.params.token,
            feil: res.locals.t('inv.passordKort'),
            googleUrl: null,
            msUrl: null,
        });
    }
    if (passord !== passordGjenta) {
        return res.render('inviteAccept', {
            gyldig: true,
            bruker,
            token: req.params.token,
            feil: res.locals.t('inv.ulike'),
            googleUrl: null,
            msUrl: null,
        });
    }

    const hash = bcrypt.hashSync(passord, 10);
    await usersRepo.settPassordOgAktiver(bruker.id, hash);

    // Har brukeren tofaktor, MÅ den passeres også her. Lenken beviser bare at
    // man har tilgang til e-postkassen — og en kapret e-postkasse er nøyaktig
    // det tofaktor skal beskytte mot. Uten dette var en passordtilbakestilling
    // en vei rundt andrefaktoren.
    if (tofaktor.harTofaktor(bruker)) {
        req.session.tofaktor = { userId: bruker.id, tenantId: req.tenant.id, startet: Date.now() };
        return res.redirect(`${req.tenant.basePath}/logg-inn/kode`);
    }

    req.session.user = { id: bruker.id, tenantId: req.tenant.id, rolle: bruker.rolle, navn: bruker.navn, epost: bruker.epost, sprak: bruker.sprak || null, tema: bruker.tema || null };
    res.redirect(bruker.rolle === 'admin' ? `${req.tenant.basePath}/admin` : `${req.tenant.basePath}/`);
});

module.exports = router;

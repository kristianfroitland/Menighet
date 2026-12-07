const { passordMerke } = require('../oktSikkerhet');
const bcrypt = require('bcryptjs');
const { lagRouter } = require('../ruter');
const router = lagRouter();

const usersRepo = require('../repos/users');
const tenantsRepo = require('../repos/tenants');
const tofaktor = require('../tofaktor');
const sperre = require('../innloggingssperre');
const { innloggingsUrl } = require('../oauth');
const { loggInn } = require('./tenantAuth');

/**
 * Hva lenken får gjøre (v1.64). Passordet ligger på kontoen, som er felles for personens
 * organisasjoner, så en lenke som setter det, setter det overalt.
 *  - `eksisterende`: kontoen er BEKREFTET (passordet satt av personen selv via en lenke som bare
 *    gikk på e-post) og i bruk et annet sted — personen blir med ved å skrive passordet de har.
 *    Et ubekreftet passord kan en admin ha satt eller sett; fikk det åpne en ny organisasjon,
 *    kunne den adminen logget inn som personen der også.
 *  - `kanSetteNytt`: et nytt passord kan settes bare når lenken gikk på e-post alene
 *    (`lenke_kun_epost`), eller når kontoen ikke er aktiv noe annet sted. Ellers kunne en admin
 *    som har sett lenken (den vises når e-post ikke er satt opp), satt passordet og logget inn
 *    som personen i en ANNEN organisasjon.
 *  - `bekreftNytt`: personen har en ubekreftet konto i bruk et annet sted, og velger et nytt
 *    passord én gang for å bekrefte den. Etter det legges de til med én gang.
 *
 * «Bli med» gjelder bare en invitasjon (1.103). En lenke til en rad som alt er aktiv, er «Glemt
 * passord» eller «Send nytt passord», og der skal personen velge et nytt passord, ikke bli spurt
 * om det de har glemt.
 */
function modus(bruker) {
    const harPassord = !!bruker.passord_hash;
    const andreAktive = Number(bruker.andre_aktive) > 0;
    const bekreftet = !!bruker.konto_bekreftet;
    return {
        eksisterende: bruker.status === 'invited' && harPassord && andreAktive && bekreftet,
        kanSetteNytt: !!bruker.lenke_kun_epost || !andreAktive,
        bekreftNytt: harPassord && andreAktive && !bekreftet,
    };
}

/**
 * Organisasjonene der et nytt passord fra denne lenken også gjelder (1.103), som tekst («A og B»), eller null.
 * Passordet ligger på kontoen. Før sto det ikke på siden: en som ble med i en ny menighet, trodde passordet var
 * for den alene, prøvde det gamle i den første, og ble sperret ute der (passordbyttet logger også ut de andre
 * øktene, se oktSikkerhet.js).
 */
async function gjelderOgsa(bruker, t) {
    if (!bruker.konto_id || !(Number(bruker.andre_aktive) > 0)) return null;
    const navn = (await usersRepo.medlemskap(bruker.konto_id))
        .filter((m) => m.id !== bruker.id)
        .map((m) => tenantsRepo.organisasjonsnavn(m.site_navn, m.tenant_navn));
    return navn.length ? new Intl.ListFormat(t.sprak || 'nb', { type: 'conjunction' }).format(navn) : null;
}

async function vis(req, res, bruker, token, feil = '', status = 200) {
    res.status(status).render('inviteAccept', {
        gyldig: true,
        bruker,
        token,
        feil,
        gjelderOgsa: await gjelderOgsa(bruker, res.locals.t),
        ...modus(bruker),
        googleUrl: req.tenant.sso.google.aktivert ? innloggingsUrl(req, req.tenant, 'google') : null,
        msUrl: req.tenant.sso.microsoft.aktivert ? innloggingsUrl(req, req.tenant, 'microsoft') : null,
    });
}

async function hentGyldig(req, res) {
    const bruker = await usersRepo.finnVedInviteToken(req.params.token);
    if (!bruker || bruker.tenant_id !== req.tenant.id) {
        res.status(404).render('inviteAccept', { gyldig: false, feil: '' });
        return null;
    }
    return bruker;
}

/** Logger inn etter at lenken er brukt — med tofaktor først, hvis kontoen har det. */
async function fullfor(req, res, userId) {
    const bruker = await usersRepo.finn(req.tenant.id, userId);
    // Har brukeren tofaktor, MÅ den passeres også her. Lenken beviser bare at
    // man har tilgang til e-postkassen — og en kapret e-postkasse er nøyaktig
    // det tofaktor skal beskytte mot. Uten dette var en passordtilbakestilling
    // en vei rundt andrefaktoren.
    if (tofaktor.harTofaktor(bruker)) {
        req.session.tofaktor = { userId: bruker.id, tenantId: req.tenant.id, startet: Date.now(), passordMerke: passordMerke(bruker) };
        return res.redirect(`${req.tenant.basePath}/logg-inn/kode`);
    }
    loggInn(req, bruker);
    res.redirect(bruker.rolle === 'admin' ? `${req.tenant.basePath}/admin` : `${req.tenant.basePath}/`);
}

router.get('/:token', async (req, res) => {
    const bruker = await hentGyldig(req, res);
    if (bruker) await vis(req, res, bruker, req.params.token);
});

router.post('/:token', async (req, res) => {
    const bruker = await hentGyldig(req, res);
    if (!bruker) return;
    const token = req.params.token;
    const m = modus(bruker);
    const passord = req.body.passord || '';

    // Bli med med passordet man har. Samme sperre som innloggingen: ellers var dette en
    // vei rundt gjettingssperren.
    if (req.body.handling === 'eksisterende') {
        if (!m.eksisterende) return vis(req, res, bruker, token);
        if (sperre.erUtestengt(bruker)) return vis(req, res, bruker, token, sperre.sperremelding(bruker, res.locals.t));
        if (bruker.konto_sperret) return vis(req, res, bruker, token, sperre.deaktivertMelding(res.locals.t));
        if (!(await usersRepo.sjekkKontoPassord(bruker.konto_id, passord))) {
            const tilstand = sperre.nesteTilstandEtterFeil(bruker);
            await usersRepo.registrerFeiletInnlogging(bruker.id, tilstand);
            return vis(req, res, bruker, token, tilstand.deaktiver ? sperre.deaktivertMelding(res.locals.t) : res.locals.t('innlogging.feilPassord'));
        }
        await usersRepo.aktiverRad(bruker.id);
        if (!tofaktor.harTofaktor(bruker)) await usersRepo.nullstillFeiledeInnlogginger(bruker.id);
        return fullfor(req, res, bruker.id);
    }

    if (!m.kanSetteNytt) return vis(req, res, bruker, token, res.locals.t('inv.kanIkkeSetteNytt'));
    if (passord.length < 8) return vis(req, res, bruker, token, res.locals.t('inv.passordKort'));
    if (passord !== (req.body.passordGjenta || '')) return vis(req, res, bruker, token, res.locals.t('inv.ulike'));

    // Gikk lenken bare på e-post, beviser den at personen eier adressen: kontoen er bekreftet
    // og kan legges til i nye organisasjoner med én gang (se migrering 061).
    await usersRepo.settPassordOgAktiver(bruker.id, bcrypt.hashSync(passord, 10), { bekreftet: !!bruker.lenke_kun_epost });
    return fullfor(req, res, bruker.id);
});

module.exports = router;

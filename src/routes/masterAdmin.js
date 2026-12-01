const { passordMerke } = require('../oktSikkerhet');
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');
const { lagRouter } = require('../ruter');
const { MODULER, tekster: modulTekster } = require('../moduler');
const router = lagRouter();

const tofaktor = require('../tofaktor');
const { verifiser } = require('../totp');

// Samme korte vindu som for tenant-brukere: en halvferdig innlogging skal
// ikke bli stående åpen.
const TOFAKTOR_VINDU_MS = 5 * 60 * 1000;

const masterAdminsRepo = require('../repos/masterAdmins');
const sperre = require('../innloggingssperre');
const masterInnlogging = require('../masterInnlogging');
const proveperiode = require('../proveperiode');
const tenantsRepo = require('../repos/tenants');
const usersRepo = require('../repos/users');
const staffingRolesRepo = require('../repos/staffingRoles');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { erGyldig } = require('../i18n');
const { kreverMasterAdmin, revaliderMasterAdmin } = require('../middleware/tenant');
const { grunnUrlFraForesporsel, iDag } = require('../helpers');
const smtp2go = require('../smtp2go');
const { sendTest } = require('../mailer');
const { config } = require('../config');

const feilloggRepo = require('../repos/feillogg');
const henvendelserRepo = require('../repos/henvendelser');
const { visFeil } = require('../feilside');
const { skrivUtlevering } = require('../utlevering');
const vedlegg = require('../vedlegg');
const ressursRepo = require('../repos/ressursbruk');
const lagring = require('../lagring');
const samtidig = require('../samtidig');

// Feilkodene fra tenantsRepo.tolkOrganisasjon/oppdaterOrganisasjon → tekst.
const FEILTEKST = {
    navn: 'mst.feilNavn',
    slug: 'mst.feilSlug',
    siteNavn: 'mst.feilSiteNavn',
    siteUndertekst: 'mst.feilUndertekst',
    kalenderDomene: 'mst.feilKalenderdomene',
    varighet: 'mst.feilVarighet',
    'slug-opptatt': 'mst.feilSlugOpptatt',
    slettAktiv: 'mst.feilSlettAktiv',
    slettBekreft: 'mst.feilSlettBekreft',
};

// Antall uløste feil, til knappen i master-panelet. Feiler oppslaget (f.eks.
// før migrering 052 er kjørt), står den bare uten tall.
router.use(async (req, res, next) => {
    if (req.session.masterAdmin) {
        try {
            res.locals.antallFeil = await feilloggRepo.antallAapne();
            res.locals.antallInnboks = await henvendelserRepo.antallUleste();
        } catch { /* uten tall */ }
    }
    next();
});

router.use('/innboks', kreverMasterAdmin, require('./masterInnboks'));

router.post('/logg-inn', async (req, res) => {
    const epost = (req.body.epost || '').trim().toLowerCase();
    const passord = req.body.passord || '';

    const bruker = await masterAdminsRepo.finnVedEpost(epost);

    if (sperre.erUtestengt(bruker)) {
        return res.render('masterLogin', { feil: sperre.sperremelding(bruker, res.locals.t), epostUtfylt: epost });
    }

    const ok = bruker && (await bcrypt.compare(passord, bruker.passord_hash));
    // Med tofaktor på opprettes ingen sesjon før koden er bekreftet — og
    // feiltelleren nullstilles først da, ellers kunne den som har passordet
    // resette sperren mellom hver runde med kodegjetting.
    if (ok) return masterInnlogging.slippInn(req, res, bruker);

    if (bruker) {
        const tilstand = await masterInnlogging.registrerFeil(bruker);
        if (tilstand.laastUteTil) {
            return res.render('masterLogin', {
                feil: sperre.sperremelding({ laast_ute_til: tilstand.laastUteTil }, res.locals.t),
                epostUtfylt: epost,
            });
        }
    }

    return res.render('masterLogin', { feil: res.locals.t('innlogging.feilPassord'), epostUtfylt: epost });
});

/**
 * Super-adminens språkvalg. Speiler /min-konto/sprak på tenant-siden, men
 * lagres på master_admins og legges i session.masterAdmin, som er det
 * res.locals.t leser når det ikke finnes noen tenant-bruker.
 */
router.post('/sprak', kreverMasterAdmin, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect('/master');
    const valgt = req.body.sprak || '';
    if (!erGyldig(valgt)) return res.redirect('/master');
    await masterAdminsRepo.settSprak(req.session.masterAdmin.id, valgt);
    req.session.masterAdmin.sprak = valgt;
    res.redirect('/master');
});

router.get('/logg-ut', (req, res) => {
    req.session.masterAdmin = null;
    req.session.masterTofaktor = null;
    res.redirect('/master');
});

// ---------- Andre faktor ved innlogging ----------

router.post('/logg-inn/kode', async (req, res) => {
    const ventende = req.session.masterTofaktor;
    if (!ventende || !ventende.startet || Date.now() - ventende.startet > TOFAKTOR_VINDU_MS) {
        req.session.masterTofaktor = null;
        return res.render('masterLogin', { feil: res.locals.t('innlogging.forSent'), epostUtfylt: '' });
    }

    const bruker = await masterAdminsRepo.finnVedId(ventende.id);
    if (!bruker || sperre.erUtestengt(bruker)) {
        req.session.masterTofaktor = null;
        return res.render('masterLogin', { feil: res.locals.t('innlogging.paaNytt'), epostUtfylt: '' });
    }

    const resultat = await tofaktor.sjekkKode(bruker, req.body.kode);
    if (!resultat.ok) {
        // Feil kode teller på samme sperre som feil passord.
        const tilstand = sperre.nesteTilstandEtterFeil(bruker);
        if (tilstand.deaktiver) {
            tilstand.deaktiver = false;
            tilstand.laastUteTil = new Date(Date.now() + sperre.SPERRE_MINUTTER * 60000);
        }
        await masterAdminsRepo.registrerFeiletInnlogging(bruker.id, tilstand);
        if (tilstand.laastUteTil) {
            req.session.masterTofaktor = null;
            return res.render('masterLogin', {
                feil: sperre.sperremelding({ laast_ute_til: tilstand.laastUteTil }, res.locals.t),
                epostUtfylt: '',
            });
        }
        return res.render('masterTofaktor', { feil: res.locals.t('innlogging.feilKode') });
    }

    if (resultat.viaReservekode) {
        await masterAdminsRepo.settReservekoder(bruker.id, resultat.nyeReservekoder);
    }
    if (bruker.feilede_innlogginger > 0) {
        await masterAdminsRepo.nullstillFeiledeInnlogginger(bruker.id);
    }
    req.session.masterTofaktor = null;
    req.session.masterAdmin = { passordMerke: passordMerke(bruker), id: bruker.id, epost: bruker.epost, navn: bruker.navn, sprak: bruker.sprak };
    res.redirect(resultat.viaReservekode ? '/master/tofaktor?reservekode=1' : '/master');
});

// ---------- Egen tofaktor-oppsett ----------

router.get('/tofaktor', kreverMasterAdmin, async (req, res) => {
    const bruker = await masterAdminsRepo.finnVedId(req.session.masterAdmin.id);
    res.render('masterTofaktorOppsett', {
        bruker,
        harTofaktor: tofaktor.harTofaktor(bruker),
        antallReservekoder: (bruker.totp_reservekoder || '').split('\n').filter(Boolean).length,
        etterReservekode: req.query.reservekode === '1',
        feil: req.query.feil || '',
        hemmelighet: null,
        qrSvg: null,
        csrf: sikreCsrf(req),
    });
});

router.post('/tofaktor/start', kreverMasterAdmin, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect('/master/tofaktor');
    const bruker = await masterAdminsRepo.finnVedId(req.session.masterAdmin.id);

    const hemmelighet = tofaktor.lagHemmelighet();
    if (!(await masterAdminsRepo.settTotpHemmelighet(bruker.id, tofaktor.krypterHemmelighet(hemmelighet)))) return res.redirect('/master/tofaktor');
    res.render('masterTofaktorOppsett', {
        bruker,
        harTofaktor: false,
        antallReservekoder: 0,
        etterReservekode: false,
        feil: '',
        hemmelighet,
        qrSvg: await qrFor(hemmelighet, bruker.epost),
        csrf: sikreCsrf(req),
    });
});

router.post('/tofaktor/aktiver', kreverMasterAdmin, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect('/master/tofaktor');
    const bruker = await masterAdminsRepo.finnVedId(req.session.masterAdmin.id);
    const hemmelighet = tofaktor.hemmelighetFor(bruker);
    if (!hemmelighet) return res.redirect('/master/tofaktor');

    if (!verifiser(hemmelighet, req.body.kode)) {
        return res.render('masterTofaktorOppsett', {
            bruker,
            harTofaktor: false,
            antallReservekoder: 0,
            etterReservekode: false,
            feil: res.locals.t('innlogging.kodeStemteIkke'),
            hemmelighet,
            qrSvg: await qrFor(hemmelighet, bruker.epost),
            csrf: sikreCsrf(req),
        });
    }

    const koder = tofaktor.lagReservekoder();
    await masterAdminsRepo.aktiverTotp(bruker.id, tofaktor.hashReservekoder(koder));
    res.render('masterReservekoder', { koder });
});

router.post('/tofaktor/nye-reservekoder', kreverMasterAdmin, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect('/master/tofaktor');
    const bruker = await masterAdminsRepo.finnVedId(req.session.masterAdmin.id);
    if (!tofaktor.harTofaktor(bruker)) return res.redirect('/master/tofaktor');
    if (!verifiser(tofaktor.hemmelighetFor(bruker), req.body.kode)) {
        return res.redirect('/master/tofaktor?feil=' + encodeURIComponent('Feil kode fra autentiseringsappen.'));
    }
    const koder = tofaktor.lagReservekoder();
    await masterAdminsRepo.aktiverTotp(bruker.id, tofaktor.hashReservekoder(koder));
    res.render('masterReservekoder', { koder });
});

router.post('/tofaktor/av', kreverMasterAdmin, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect('/master/tofaktor');
    const bruker = await masterAdminsRepo.finnVedId(req.session.masterAdmin.id);
    if (!bruker || !(await bcrypt.compare(req.body.passord || '', bruker.passord_hash))) {
        return res.redirect('/master/tofaktor?feil=' + encodeURIComponent('Feil passord — tofaktor ble ikke slått av.'));
    }
    await masterAdminsRepo.slaAvTotp(bruker.id);
    res.redirect('/master/tofaktor');
});

function qrFor(hemmelighet, epost) {
    return QRCode.toString(tofaktor.otpauthUrl(hemmelighet, epost, 'Showflow master-admin'), {
        type: 'svg',
        margin: 1,
        width: 200,
    });
}

router.get('/', async (req, res) => {
    if (!req.session.masterAdmin || !(await revaliderMasterAdmin(req))) {
        return res.render('masterLogin', { feil: '', epostUtfylt: req.query.epost || '' });
    }
    const tenants = await tenantsRepo.listAlle();
    res.render('masterDashboard', {
        tenants,
        csrf: sikreCsrf(req),
        nyTenantFeil: '',
        opprettetInvitasjon: null,
        slettet: req.query.slettet === '1',
        ...epostStatus(req),
    });
});

// ---------- E-post (v1.65): status, og en test av nøkkelen og avsenderen ----------

// Faste koder, aldri tekst fra adressen. Hva smtp2go svarte, står i feilloggen.
const EPOST_TESTKODER = ['av', 'mottaker', 'kontakt', 'avvist'];
function epostStatus(req) {
    return {
        epostPa: smtp2go.erPaa(),
        epostFra: config.epost.fra,
        epostTestSendt: req.query.epostTest === 'ok',
        epostTestFeil: EPOST_TESTKODER.includes(req.query.epostTest) ? req.query.epostTest : '',
    };
}

router.post('/epost-test', kreverMasterAdmin, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect('/master');
    const { sendt, grunn } = await sendTest(req.session.masterAdmin.epost, res.locals.t);
    res.redirect(`/master?epostTest=${sendt ? 'ok' : grunn}`);
});

// ---------- Feillogg (src/feillogg.js) ----------

router.get('/feil', kreverMasterAdmin, async (req, res) => {
    const [aapne, loste] = await Promise.all([feilloggRepo.hentAapne(), feilloggRepo.hentLoste()]);
    res.render('masterFeil', { aapne, loste, csrf: sikreCsrf(req) });
});

router.post('/feil/alle-lost', kreverMasterAdmin, async (req, res) => {
    if (sjekkCsrf(req)) await feilloggRepo.markerAlleLost();
    res.redirect('/master/feil');
});

router.post('/feil/slett-loste', kreverMasterAdmin, async (req, res) => {
    if (sjekkCsrf(req)) await feilloggRepo.slettLoste();
    res.redirect('/master/feil');
});

router.post('/feil/:id/lost', kreverMasterAdmin, async (req, res) => {
    if (sjekkCsrf(req)) await feilloggRepo.markerLost(req.params.id);
    res.redirect('/master/feil');
});

// ---------- Ressursbruk (v1.60): grunnlaget for å ta betalt etter bruk ----------

/** Måneden i adressen (`?maaned=2026-10`), ellers inneværende måned (norsk tid). */
function maanedFra(raa) {
    const treff = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(raa || ''));
    const maaned = treff ? treff[0] : samtidig.dagen().slice(0, 7);
    const [aar, mnd] = maaned.split('-').map(Number);
    const sisteDag = new Date(Date.UTC(aar, mnd, 0)).getUTCDate();
    return { maaned, fra: `${maaned}-01`, til: `${maaned}-${String(sisteDag).padStart(2, '0')}` };
}

async function ressursRader(periode) {
    return (await ressursRepo.oversikt(periode)).map((r) => ({ ...r, naa: samtidig.antallNaa(r.id) }));
}

// Besøksstatistikken for de offentlige sidene (v1.102, src/besok.js): de siste 7, 30, 90 eller 365 dagene.
const BESOK_PERIODER = [7, 30, 90, 365];
router.get('/besok', kreverMasterAdmin, async (req, res) => {
    const dager = BESOK_PERIODER.includes(Number(req.query.dager)) ? Number(req.query.dager) : 30;
    const til = iDag();
    const fra = new Date(Date.parse(`${til}T00:00:00Z`) - (dager - 1) * 86400000).toISOString().slice(0, 10);
    const stat = await require('../repos/besok').statistikk(fra, til);
    // Alle dagene i perioden, også de uten besøk, så søylene står der dagene er.
    const kart = new Map(stat.perDag.map((d) => [d.dag, d]));
    const alleDager = Array.from({ length: dager }, (_, i) => {
        const dag = new Date(Date.parse(`${fra}T00:00:00Z`) + i * 86400000).toISOString().slice(0, 10);
        return kart.get(dag) || { dag, visninger: 0, unike: 0 };
    });
    // Søylene: per dag i en måned, per uke (fra mandag) i 90 dager, per måned i et år.
    const inndeling = dager <= 30 ? 'dag' : dager <= 90 ? 'uke' : 'maned';
    const nokkel = (dag) => {
        if (inndeling === 'dag') return dag;
        if (inndeling === 'maned') return dag.slice(0, 7);
        const d = new Date(`${dag}T00:00:00Z`);
        return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10);
    };
    const soyler = [];
    for (const d of alleDager) {
        const k = nokkel(d.dag);
        const siste = soyler[soyler.length - 1];
        if (siste && siste.nokkel === k) {
            siste.visninger += d.visninger;
            siste.unike += d.unike;
        } else {
            soyler.push({ nokkel: k, visninger: d.visninger, unike: d.unike });
        }
    }
    const sum = (felt) => alleDager.reduce((n, d) => n + d[felt], 0);
    res.render('masterBesok', {
        stat, soyler, inndeling, dager, perioder: BESOK_PERIODER, fra, til,
        totalt: { visninger: sum('visninger'), unike: sum('unike') },
    });
});

router.get('/ressursbruk', kreverMasterAdmin, async (req, res) => {
    const periode = maanedFra(req.query.maaned);
    res.render('masterRessursbruk', {
        rader: await ressursRader(periode),
        ...periode,
        csrf: sikreCsrf(req),
        malt: req.query.malt === '1',
    });
});

// Måler lagringen nå i stedet for å vente på jobben (hver sjette time). Bare lesing.
router.post('/ressursbruk/mal', kreverMasterAdmin, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect('/master/ressursbruk');
    await lagring.malAlle();
    const maaned = maanedFra(req.body.maaned).maaned;
    res.redirect(`/master/ressursbruk?maaned=${maaned}&malt=1`);
});

// Til fakturering: semikolon og BOM, så Excel åpner den riktig med æøå. Cellene går
// gjennom eksportens felt(), som gjør at et organisasjonsnavn aldri kan bli en formel.
router.get('/ressursbruk.csv', kreverMasterAdmin, async (req, res) => {
    const t = res.locals.t;
    const periode = maanedFra(req.query.maaned);
    const rader = await ressursRader(periode);
    const tall = new Intl.NumberFormat(t.sprak || 'nb', { maximumFractionDigits: 1, useGrouping: false });
    const celle = require('../eksport').felt;
    const jaNei = (b) => t(b ? 'ressurs.ja' : 'ressurs.nei');
    const linjer = [[
        t('ressurs.kolOrganisasjon'), t('ressurs.kolAdresse'), t('ressurs.kolStatus'), t('ressurs.kolLagringMb'),
        t('ressurs.kolFiler'), t('ressurs.kolMaaned'), t('ressurs.kol30'), t('ressurs.egetDomene'), t('ressurs.sso'),
        t('ressurs.kolPersoner'),
    ]];
    for (const r of rader) {
        linjer.push([
            r.navn, r.slug, t(r.status === 'active' ? 'mst.statusAktiv' : 'mst.statusSuspendert'),
            r.bytes === null ? '' : tall.format(r.bytes / 1048576), r.filer === null ? '' : r.filer,
            r.maksPeriode, r.maks30, r.egetDomene || jaNei(false), jaNei(r.sso), r.aktive,
        ]);
    }
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="ressursbruk-${periode.maaned}.csv"`);
    res.set('Cache-Control', 'no-store');
    res.send('\ufeff' + linjer.map((l) => l.map(celle).join(';')).join('\r\n') + '\r\n');
});

router.post('/tenants/opprett', kreverMasterAdmin, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect('/master');

    const slug = (req.body.slug || '').trim().toLowerCase();
    const navn = (req.body.navn || '').trim();
    const kalenderDomene = (req.body.kalenderDomene || '').trim().toLowerCase();
    const adminEpost = (req.body.adminEpost || '').trim().toLowerCase();
    const adminNavn = (req.body.adminNavn || '').trim();

    const t = res.locals.t;
    const feilmeldinger = [];
    if (!tenantsRepo.gyldigSlug(slug)) feilmeldinger.push(t(FEILTEKST.slug));
    if (!navn) feilmeldinger.push(t(FEILTEKST.navn));
    if (!tenantsRepo.gyldigKalenderdomene(kalenderDomene)) feilmeldinger.push(t(FEILTEKST.kalenderDomene));
    if (!adminEpost || !adminNavn) feilmeldinger.push(t('mst.feilAdmin'));

    if (feilmeldinger.length > 0) {
        const tenants = await tenantsRepo.listAlle();
        return res.render('masterDashboard', {
            tenants,
            csrf: sikreCsrf(req),
            nyTenantFeil: feilmeldinger.join(' '),
            opprettetInvitasjon: null,
        });
    }

    let tenantId;
    try {
        tenantId = await tenantsRepo.opprett({ slug, navn, kalenderDomene, opprettetAv: req.session.masterAdmin.id });
    } catch (dbFeil) {
        const tenants = await tenantsRepo.listAlle();
        if (dbFeil.code !== 'ER_DUP_ENTRY') console.error('Klarte ikke opprette organisasjonen:', dbFeil);
        const melding = t(dbFeil.code === 'ER_DUP_ENTRY' ? FEILTEKST['slug-opptatt'] : 'mst.feilOpprett');
        return res.render('masterDashboard', { tenants, csrf: sikreCsrf(req), nyTenantFeil: melding, opprettetInvitasjon: null });
    }

    await staffingRolesRepo.seedStandardroller(tenantId);

    const { inviteToken } = await usersRepo.opprettInvitasjon(tenantId, {
        navn: adminNavn,
        epost: adminEpost,
        rolle: 'admin',
    });

    const tenants = await tenantsRepo.listAlle();
    const baseUrl = grunnUrlFraForesporsel(req);
    res.render('masterDashboard', {
        tenants,
        csrf: sikreCsrf(req),
        nyTenantFeil: '',
        opprettetInvitasjon: { navn: adminNavn, url: `${baseUrl}/t/${slug}/invite/${inviteToken}` },
    });
});

// ---------- Redigere en organisasjon etter opprettelse (v1.52) ----------
// Før kunne navn, adresse, visningsnavn, kalenderdomene og møtelengde bare
// endres i databasen. Adressebytte: se tenantsRepo.oppdaterOrganisasjon.

async function visOrganisasjon(req, res, tenant, { verdier, feil = [] } = {}) {
    res.render('masterTenant', {
        org: tenant,
        verdier: verdier || {
            navn: tenant.navn,
            slug: tenant.slug,
            siteNavn: tenant.settings.siteNavn,
            siteUndertekst: tenant.settings.siteUndertekst,
            kalenderDomene: tenant.settings.kalenderDomene,
            moteVarighetMin: tenant.settings.moteVarighetMin,
        },
        feil: feil.map((k) => res.locals.t(FEILTEKST[k] || 'mst.feilOpprett')),
        historikk: await tenantsRepo.hentSlugHistorikk(tenant.id),
        harSso: tenant.sso.google.aktivert || tenant.sso.microsoft.aktivert,
        grunnUrl: grunnUrlFraForesporsel(req),
        // Faste koder, aldri tekst fra adressen — en lenke skal ikke kunne vise en egen melding.
        lagret: req.method === 'GET' ? ({ 1: 'mst.lagret', byttet: 'mst.adresseByttet', moduler: 'modul.lagret', lisens: 'mst.lisensLagret', forlenget: 'mst.forlenget' })[req.query.lagret] || null : null,
        forlengDager: proveperiode.FORLENG_DAGER,
        moduler: modulTekster(res.locals.t),
        csrf: sikreCsrf(req),
    });
}

async function finnOrganisasjon(req) {
    const id = Number.parseInt(req.params.id, 10);
    return Number.isInteger(id) && id > 0 ? tenantsRepo.hentTenantVedId(id) : null;
}

router.get('/tenants/:id', kreverMasterAdmin, async (req, res) => {
    const tenant = await finnOrganisasjon(req);
    if (!tenant) return visFeil(res, 404);
    await visOrganisasjon(req, res, tenant);
});

router.post('/tenants/:id', kreverMasterAdmin, async (req, res) => {
    const tenant = await finnOrganisasjon(req);
    if (!tenant) return visFeil(res, 404);
    if (!sjekkCsrf(req)) return res.redirect(`/master/tenants/${tenant.id}`);

    const { verdier, feil } = tenantsRepo.tolkOrganisasjon(req.body);
    if (feil.length > 0) return visOrganisasjon(req, res, tenant, { verdier, feil });
    const utfall = await tenantsRepo.oppdaterOrganisasjon(tenant.id, verdier);
    if (!utfall.ok) return visOrganisasjon(req, res, tenant, { verdier, feil: [utfall.feil] });
    res.redirect(`/master/tenants/${tenant.id}?lagret=${utfall.gammelSlug ? 'byttet' : '1'}`);
});

// ---------- Funksjoner per organisasjon (v1.63, src/moduler.js) ----------
// Boksene sender det som er PÅ; det som er AV lagres på nivå «master». Organisasjonens egen
// admin kan skjule mer (nivå «org»), men aldri slå på noe som er av her.
router.post('/tenants/:id/moduler', kreverMasterAdmin, async (req, res) => {
    const tenant = await finnOrganisasjon(req);
    if (!tenant) return visFeil(res, 404);
    if (!sjekkCsrf(req)) return res.redirect(`/master/tenants/${tenant.id}`);
    let pa = req.body.modul || [];
    if (!Array.isArray(pa)) pa = [pa];
    await tenantsRepo.settModulerAv(tenant.id, 'master', MODULER.filter((m) => !pa.includes(m)));
    res.redirect(`/master/tenants/${tenant.id}?lagret=moduler#moduler`);
});

// ---------- Avslutte en organisasjon: utlevering og sletting (v1.53) ----------

router.get('/tenants/:id/utlevering.zip', kreverMasterAdmin, async (req, res) => {
    const tenant = await finnOrganisasjon(req);
    if (!tenant) return visFeil(res, 404);
    const dato = new Date().toISOString().slice(0, 10);
    res.set('Content-Type', 'application/zip');
    res.set('Content-Disposition', `attachment; filename="${tenant.slug}-alle-data-${dato}.zip"`);
    res.set('Cache-Control', 'no-store');
    try {
        await skrivUtlevering(tenant.id, res, res.locals.t);
        console.log(`Utlevering: alle data for organisasjon ${tenant.id} lastet ned av master-admin ${req.session.masterAdmin.id}`);
    } catch (feil) {
        console.error(`Utlevering for organisasjon ${tenant.id} feilet:`, feil);
        // Før første byte: en vanlig feilside. Etter: avbryt, så nettleseren ser en
        // avbrutt nedlasting i stedet for en fil som ser hel ut.
        if (!res.headersSent) return visFeil(res, 500);
        res.destroy();
    }
});

router.post('/tenants/:id/slett', kreverMasterAdmin, async (req, res) => {
    const tenant = await finnOrganisasjon(req);
    if (!tenant) return visFeil(res, 404);
    if (!sjekkCsrf(req)) return res.redirect(`/master/tenants/${tenant.id}`);
    // To vilkår før noe slettes: organisasjonen er suspendert (ingen er inne), og
    // adressen er skrevet inn — ett klikk på feil rad skal ikke kunne slette en kunde.
    if (tenant.status !== 'suspended') return visOrganisasjon(req, res, tenant, { feil: ['slettAktiv'] });
    if (String(req.body.bekreft || '').trim().toLowerCase() !== tenant.slug) {
        return visOrganisasjon(req, res, tenant, { feil: ['slettBekreft'] });
    }
    if (!(await tenantsRepo.slettOrganisasjon(tenant.id))) return visOrganisasjon(req, res, tenant, { feil: ['slettAktiv'] });
    await vedlegg.fjernOrganisasjonensFiler(tenant.id);
    console.log(`Organisasjon ${tenant.id} («${tenant.navn}», /t/${tenant.slug}/) slettet av master-admin ${req.session.masterAdmin.id}`);
    res.redirect('/master?slettet=1');
});

// `tilbake=side` sender tilbake til organisasjonens egen side (fast verdi — aldri en adresse fra skjemaet).
const tilbakeEtterStatus = (req) => (req.body.tilbake === 'side' ? `/master/tenants/${Number.parseInt(req.params.id, 10) || 0}` : '/master');

// Prøveperioden (v1.73): lisens (en vanlig kunde fra nå av) eller forlengelse. Begge åpner en stengt prøve igjen.
router.post('/tenants/:id/lisens', kreverMasterAdmin, async (req, res) => {
    const tenant = await finnOrganisasjon(req);
    if (!tenant) return visFeil(res, 404);
    if (sjekkCsrf(req) && (await tenantsRepo.gjorTilLisens(tenant.id))) return res.redirect(`/master/tenants/${tenant.id}?lagret=lisens`);
    res.redirect(`/master/tenants/${tenant.id}`);
});

router.post('/tenants/:id/forleng', kreverMasterAdmin, async (req, res) => {
    const tenant = await finnOrganisasjon(req);
    if (!tenant) return visFeil(res, 404);
    if (sjekkCsrf(req) && (await tenantsRepo.forlengProve(tenant.id, proveperiode.FORLENG_DAGER))) return res.redirect(`/master/tenants/${tenant.id}?lagret=forlenget`);
    res.redirect(`/master/tenants/${tenant.id}`);
});

router.post('/tenants/:id/suspender', kreverMasterAdmin, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect('/master');
    await tenantsRepo.settStatus(req.params.id, 'suspended');
    res.redirect(tilbakeEtterStatus(req));
});

router.post('/tenants/:id/aktiver', kreverMasterAdmin, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect('/master');
    await tenantsRepo.settStatus(req.params.id, 'active');
    res.redirect(tilbakeEtterStatus(req));
});

module.exports = router;

const crypto = require('crypto');
const { lagRouter } = require('../ruter');
const router = lagRouter();
const planUtkast = require('../planUtkast');
const { harLovsang } = require('../tilganger');

const meetingsRepo = require('../repos/meetings');
const staffingRolesRepo = require('../repos/staffingRoles');
const usersRepo = require('../repos/users');
const { bygIcs } = require('../ics');
const { grunnUrlFraForesporsel } = require('../helpers');
const { harModul } = require('../moduler');
const { lagOversetter } = require('../i18n');

function nokkelOk(gitt, forventet) {
    const a = Buffer.from(gitt || '');
    const b = Buffer.from(forventet || '');
    if (a.length !== b.length || b.length === 0) return false;
    return crypto.timingSafeEqual(a, b);
}

const NEKTET = 'Ingen tilgang. Denne kalenderlenken er ugyldig eller byttet ut.\nHent den på nytt under «Din personlige lenke» på forsiden.';

/**
 * Kalenderfeeden. To slags lenker:
 *
 *  - **Personlig (`?k=<nøkkel>`, fra 1.44):** egen nøkkel per person, gir BARE
 *    den personens egne møter. Kan byttes av personen selv («Lag ny lenke»), og
 *    slutter å virke når kontoen deaktiveres eller slettes. Et `person=` lagt
 *    til for hånd ignoreres — hvem det gjelder, bestemmes av nøkkelen alene.
 *  - **Gammel (`?nokkel=<organisasjonens nøkkel>&type=person&person=<id>`):**
 *    virker fortsatt, så ingen abonnement brytes uten varsel — men bare for ÉN
 *    aktiv persons møter. `type=alle` (hele organisasjonen, standard før) er
 *    stengt; ingenting i appen laget den lenken, men hvem som helst med en
 *    personlig lenke kunne lage den selv. Admin slår av de gamle lenkene helt
 *    under Innstillinger → Oppsett (bytter organisasjonens nøkkel).
 */
router.get('/', async (req, res) => {
    const nekt = () => res.status(403).type('text/plain').send(NEKTET);

    let person = null;
    const personligNokkel = typeof req.query.k === 'string' ? req.query.k : '';
    if (personligNokkel) {
        person = await usersRepo.finnVedKalenderNokkel(req.tenant.id, personligNokkel);
    } else if (nokkelOk(req.query.nokkel, req.tenant.settings.feedNokkel)
        && req.query.type === 'person' && /^\d+$/.test(String(req.query.person || ''))) {
        const rad = await usersRepo.finn(req.tenant.id, Number(req.query.person));
        person = rad && rad.status === 'active' ? rad : null;
    }
    if (!person) return nekt();
    // Kalenderen har hentet vaktene (v1.84): kalenderkortet flytter seg ned på forsiden. Feiler det, går feeden likevel ut.
    usersRepo.merkKalenderHentet(req.tenant.id, person.id).catch((feil) => console.error('Klarte ikke merke kalenderhenting:', feil.message));

    const [moter, roller, personer] = await Promise.all([
        meetingsRepo.hentForPerson(req.tenant.id, person.id),
        staffingRolesRepo.hentMedMoteRoller(req.tenant.id),
        usersRepo.hentAlle(req.tenant.id),
    ]);

    const t = lagOversetter(person.sprak);
    // Kjøreplanen som utkast (v1.82): merket, ikke fjernet, så øvelsens oppføring fortsatt går til dem den gjelder.
    // Lovsang (v1.104) ser utkastet, som i appen: fra raden, med organisasjonens moduler.
    const lovsang = harLovsang(person, req.tenant);
    for (const m of moter) m.planSkjult = planUtkast.erSkjult(m, person.rolle, false, lovsang);
    const ics = bygIcs({
        moter,
        ovelseTittel: harModul(req.tenant, 'kjoreplan') ? (mote) => t('ovelse.iKalender', { mote }) : null,
        roller,
        personer,
        kalendernavn: req.tenant.settings.siteNavn + ' – ' + person.navn,
        personId: person.id,
        tenantSlug: req.tenant.slug,
        kalenderDomene: req.tenant.settings.kalenderDomene,
        moteVarighetMin: req.tenant.settings.moteVarighetMin,
        baseUrl: grunnUrlFraForesporsel(req),
        tenantBasePath: req.tenant.basePath,
    });
    res.set('Content-Type', 'text/calendar; charset=utf-8');
    res.set('Content-Disposition', 'inline; filename="showflow.ics"');
    res.send(ics);
});

module.exports = router;

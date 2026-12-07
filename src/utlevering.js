/**
 * Utlevering av ALLE en organisasjons data, som én zip-fil (v1.53). Brukes av
 * master-admin når en menighet sier opp: dataene gis tilbake, så slettes
 * organisasjonen (se /master/tenants/:id).
 *
 * Tre regler:
 *
 * 1) **Hviteliste av kolonner, aldri SELECT *.** En ny kolonne (et nytt passord,
 *    en ny nøkkel) kommer ikke med før noen skriver den inn her med vilje. Derfor
 *    er verken passord, tofaktor, invitasjons- og kalendernøkler, SSO-/SMTP-
 *    hemmeligheter eller push-abonnementer med.
 *
 * 2) **Organisasjonens felles data, ikke det som er mellom enkeltpersoner.** Med:
 *    alt administratorene ser i appen, pluss møtechatten (alle på møtet ser den).
 *    Ikke med: direkte- og gruppesamtaler, personlige notater og merknader på
 *    noteark, egen toneart og visningsvalg, varsler — og designbestillinger, som
 *    brukeren har valgt å holde mellom bestiller og designer (samme valg som i
 *    admins CSV-eksport, src/eksport.js). Skal noe av dette med, ta det opp med
 *    brukeren først.
 *
 * 3) **Filene med, med lesbare navn.** filer/<id>-<opprinnelig navn>; data/vedlegg.json
 *    sier hvilket punkt eller hvilken sang hver fil hører til. En fil som mangler
 *    på disk, merkes `mangler` og telles i LESMEG.txt i stedet for å stoppe alt.
 */
const fsp = require('fs/promises');
const path = require('path');
const { pool } = require('./db');
const vedlegg = require('./vedlegg');
const eksport = require('./eksport');
const { lagZip, trygtFilnavn } = require('./zip');

// Hver spørring har nøyaktig én «?» — organisasjonens id — og henter bare egne rader.
const DATASETT = [
    ['organisasjon', `SELECT t.id, t.slug, t.navn, t.opprettet, t.custom_domain, t.vilkar_godtatt, t.vilkar_versjon, s.site_navn, s.site_undertekst,
        s.mote_varighet_min, s.kalender_domene, s.logo_url, s.logo_url_negativ, s.plan_toppbilde, s.plan_logo, s.plan_skjul, s.farge_primaer, s.farge_aksent,
        s.paaminnelse_dager, s.krev_svar, s.nye_planer_utkast, s.ss_etikett_eldre, s.ss_etikett_yngre, s.ss_etikett_mat, s.ss_etikett_notat
        FROM tenants t JOIN tenant_settings s ON s.tenant_id = t.id WHERE t.id = ?`],
    // Tidene fra møter som er kjørt live (v1.97, src/repos/liveTider.js). Ingen personopplysninger.
    ['live_tider', `SELECT id, meeting_id, kjoreplan_item_id, er_ovelse, tittel, planlagt_min, startet_at, sluttet_at
        FROM live_tider WHERE tenant_id = ? ORDER BY meeting_id, startet_at, id`],
    // skjult = master-admins systembruker i organisasjonen, ikke en person hos kunden.
    ['personer', `SELECT id, navn, epost, telefon, notat, rolle, ekstra_tilganger, status, sprak, kan_bestille_design, er_designer, intercom_base, opprettet
        FROM users WHERE tenant_id = ? AND skjult = FALSE ORDER BY id`],
    ['vanlige_roller', `SELECT v.user_id, v.role_id FROM user_vanlige_roller v JOIN users u ON u.id = v.user_id
        WHERE u.tenant_id = ? AND u.skjult = FALSE`],
    ['utilgjengelighet', `SELECT u.id, u.user_id, u.dato_fra, u.dato_til, u.notat, u.opprettet FROM utilgjengelighet u
        JOIN users p ON p.id = u.user_id WHERE u.tenant_id = ? AND p.skjult = FALSE ORDER BY u.id`],
    ['roller', 'SELECT id, navn, gruppe, rekkefolge, er_matrolle, kan_eksportere_easyworship, meeting_id FROM staffing_roles WHERE tenant_id = ? ORDER BY rekkefolge, id'],
    ['roller_fjernet_fra_moter', 'SELECT a.meeting_id, a.role_id FROM mote_roller_av a JOIN meetings m ON m.id = a.meeting_id WHERE m.tenant_id = ? ORDER BY a.meeting_id, a.role_id'],
    ['moter', `SELECT id, dato, tid, tittel, notat, serie_id, kalender_avlyst, ovelse_dato, ovelse_tid, plan_toppbilde, plan_logo, plan_skjul, slutt_tekst, ovelse_slutt_tekst, plan_publisert, opprettet FROM meetings
        WHERE tenant_id = ? ORDER BY dato, tid, id`],
    ['moteserier', `SELECT id, tittel, tid, notat, monster, intervall, uke_i_maaned, ukedag, start_dato, slutt_dato,
        kjoreplan_mal_id, opprettet FROM moteserier WHERE tenant_id = ? ORDER BY id`],
    ['moteplan', `SELECT k.id, k.meeting_id, k.rekkefolge, k.tittel, k.type, k.sang_id, k.arrangement_id, k.toneart,
        k.tempo_bpm, k.taktart, k.varighet_min, k.notat, k.er_ovelse, k.forelder_id, k.lovsang_fyller FROM kjoreplan_items k JOIN meetings m ON m.id = k.meeting_id
        WHERE m.tenant_id = ? ORDER BY k.meeting_id, k.rekkefolge, k.id`],
    ['moteplan_roller', `SELECT r.kjoreplan_item_id, r.role_id FROM kjoreplan_item_roller r
        JOIN kjoreplan_items k ON k.id = r.kjoreplan_item_id JOIN meetings m ON m.id = k.meeting_id WHERE m.tenant_id = ?`],
    ['bemanning', `SELECT t.id, t.meeting_id, t.role_id, t.user_id, t.svar, t.svar_tidspunkt, t.svar_notat
        FROM tildelinger t JOIN meetings m ON m.id = t.meeting_id WHERE m.tenant_id = ? ORDER BY t.id`],
    ['bytteforesporsler', `SELECT id, meeting_id, role_id, fra_user_id, til_user_id, status, begrunnelse, opprettet,
        lost_tidspunkt FROM bytteforesporsler WHERE tenant_id = ? ORDER BY id`],
    ['maler', 'SELECT id, navn, notat, ovelse_tid, ovelse_dager, opprettet FROM kjoreplan_maler WHERE tenant_id = ? ORDER BY id'],
    ['mal_punkter', `SELECT i.id, i.mal_id, i.rekkefolge, i.tittel, i.type, i.sang_id, i.toneart, i.tempo_bpm, i.taktart,
        i.varighet_min, i.notat, i.er_ovelse, i.forelder_id, i.lovsang_fyller FROM kjoreplan_mal_items i JOIN kjoreplan_maler m ON m.id = i.mal_id
        WHERE m.tenant_id = ? ORDER BY i.mal_id, i.rekkefolge, i.id`],
    ['mal_punkt_roller', `SELECT r.mal_item_id, r.role_id FROM kjoreplan_mal_item_roller r
        JOIN kjoreplan_mal_items i ON i.id = r.mal_item_id JOIN kjoreplan_maler m ON m.id = i.mal_id WHERE m.tenant_id = ?`],
    ['sanger', `SELECT id, tittel, artist, ccli_nummer, standard_toneart, standard_tempo_bpm, standard_taktart,
        chordpro_tekst, notat, arkivert, opprettet FROM sanger WHERE tenant_id = ? ORDER BY id`],
    ['sang_arrangementer', `SELECT id, sang_id, navn, toneart, tempo_bpm, taktart, chordpro_tekst, sekvens, er_standard,
        opprettet FROM sang_arrangementer WHERE tenant_id = ? ORDER BY id`],
    // lagret_filnavn brukes bare til å finne fila, og tas ut før lagring (se under).
    ['vedlegg', `SELECT id, kjoreplan_item_id, sang_id, type, etikett, rekkefolge, opprinnelig_navn, lagret_filnavn,
        mimetype, storrelse_bytes, opprettet FROM kjoreplan_vedlegg WHERE tenant_id = ? ORDER BY id`],
    ['besok_kategorier', 'SELECT id, navn, rekkefolge, arkivert, opprettet FROM besok_kategorier WHERE tenant_id = ? ORDER BY id'],
    ['besokstall', `SELECT b.meeting_id, b.kategori_id, b.antall, b.registrert FROM besokstall b
        JOIN meetings m ON m.id = b.meeting_id WHERE m.tenant_id = ?`],
    ['sondagsskole', `SELECT s.meeting_id, s.tema_eldre, s.tema_yngre, s.mat, s.notat FROM mote_sondagsskole s
        JOIN meetings m ON m.id = s.meeting_id WHERE m.tenant_id = ?`],
    ['mat_oppgavemal', 'SELECT id, tekst, rekkefolge FROM mat_oppgave_maler WHERE tenant_id = ? ORDER BY rekkefolge, id'],
    // Intercom (v1.81): bare kanalene. Lyden lagres aldri.
    ['intercom_kanaler', 'SELECT id, navn, rekkefolge, tilgang, meeting_id, opprettet FROM intercom_kanaler WHERE tenant_id = ? ORDER BY rekkefolge, id'],
    ['intercom_medlemmer', `SELECT m.kanal_id, m.user_id, m.varsle FROM intercom_medlemmer m
        JOIN intercom_kanaler k ON k.id = m.kanal_id WHERE k.tenant_id = ? ORDER BY m.kanal_id, m.user_id`],
    // Basestasjonens lagrede oppsett (v1.86): porter, lydkortenes navn og nivåer.
    // Rollene på en kanal (v1.92).
    ['intercom_kanal_roller', `SELECT kr.kanal_id, kr.role_id FROM intercom_kanal_roller kr
        JOIN intercom_kanaler k ON k.id = kr.kanal_id WHERE k.tenant_id = ? ORDER BY kr.kanal_id, kr.role_id`],
    ['intercom_basestasjoner', 'SELECT id, navn, oppsett, oppdatert FROM intercom_basestasjoner WHERE tenant_id = ? ORDER BY navn, id'],
    ['mat_oppgaver', `SELECT o.id, o.meeting_id, o.tekst, o.rekkefolge, o.fullfort, o.fullfort_tid FROM mat_oppgaver o
        JOIN meetings m ON m.id = o.meeting_id WHERE m.tenant_id = ? ORDER BY o.id`],
    ['mat_moter', `SELECT a.meeting_id, a.meny, a.forventet_antall, a.oppdatert FROM mat_mote a
        JOIN meetings m ON m.id = a.meeting_id WHERE m.tenant_id = ?`],
    ['motechat', 'SELECT id, meeting_id, user_id, tekst, opprettet FROM mote_meldinger WHERE tenant_id = ? ORDER BY id'],
    ['aktivitetslogg', 'SELECT id, user_id, bruker_navn, handling, verdier, opprettet FROM aktivitetslogg WHERE tenant_id = ? ORDER BY id'],
];

function stiForVedlegg(tenantId, v) {
    // Navnet er laget av serveren (tilfeldig heks + endelse), men en sti skal aldri
    // kunne peke ut av mappa selv om databasen skulle inneholde noe annet.
    if (!v.lagret_filnavn || path.basename(v.lagret_filnavn) !== v.lagret_filnavn) return null;
    return v.sang_id
        ? vedlegg.stiTilSang(tenantId, v.sang_id, v.lagret_filnavn)
        : vedlegg.stiTil(tenantId, v.kjoreplan_item_id, v.lagret_filnavn);
}

function lesMeg(t, org, antall, manglerFiler) {
    const linjer = [
        t('utlevering.tittel', { navn: org ? org.site_navn || org.navn : '' }),
        t('utlevering.laget', { dato: new Date().toISOString().slice(0, 10) }),
        '',
        t('utlevering.innhold'),
        '',
        t('utlevering.ikkeMed'),
        t('utlevering.hvorfor'),
        '',
        ...Object.entries(antall).map(([navn, n]) => `data/${navn}.json: ${n}`),
    ];
    if (manglerFiler > 0) linjer.push('', t('utlevering.manglerFiler', { n: manglerFiler }));
    return linjer.join('\r\n') + '\r\n';
}

/**
 * Skriver hele utleveringen som zip til `ut` (typisk svaret). Dataene hentes FØR
 * første byte skrives, så en feil i en spørring kan fortsatt bli en vanlig feilside.
 * `t` er oversetteren til den som laster ned (LESMEG.txt).
 */
async function skrivUtlevering(tenantId, ut, t) {
    const data = {};
    for (const [navn, sql] of DATASETT) {
        const [rader] = await pool.query(sql, [tenantId]);
        data[navn] = rader;
    }
    const csv = [];
    for (const def of Object.values(eksport.TYPER)) csv.push([def.filnavn, await def.lag(tenantId)]);

    const zip = lagZip(ut);
    let manglerFiler = 0;
    for (const v of data.vedlegg) {
        const sti = stiForVedlegg(tenantId, v);
        delete v.lagret_filnavn;
        let innhold = null;
        try {
            innhold = sti ? await fsp.readFile(sti) : null;
        } catch { /* merkes som manglende under */ }
        if (!innhold) {
            v.fil = null;
            v.mangler = true;
            manglerFiler++;
            continue;
        }
        v.fil = `filer/${v.id}-${trygtFilnavn(v.opprinnelig_navn)}`;
        await zip.leggTil(v.fil, innhold);
    }
    // Toppbilder og logoer (v1.67): filnavnene står i moter.json og organisasjon.json.
    const planbilder = [...data.moter, ...data.organisasjon].flatMap((r) => [r.plan_toppbilde, r.plan_logo]).filter(Boolean);
    for (const fil of new Set(planbilder)) {
        try {
            await zip.leggTil(`filer/planbilder/${fil}`, await fsp.readFile(vedlegg.stiTilPlanbilde(tenantId, fil)));
        } catch {
            manglerFiler++;
        }
    }
    for (const [navn, rader] of Object.entries(data)) {
        await zip.leggTil(`data/${navn}.json`, JSON.stringify(rader, null, 2) + '\n', { komprimer: true });
    }
    for (const [filnavn, innhold] of csv) await zip.leggTil(`csv/${filnavn}.csv`, innhold, { komprimer: true });
    const antall = Object.fromEntries(Object.entries(data).map(([navn, rader]) => [navn, rader.length]));
    await zip.leggTil('LESMEG.txt', lesMeg(t, data.organisasjon[0], antall, manglerFiler), { komprimer: true });
    await zip.avslutt();
    return { manglerFiler };
}

module.exports = { skrivUtlevering, DATASETT };

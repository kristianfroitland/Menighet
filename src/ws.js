const { WebSocketServer } = require('ws');
const { URL } = require('url');
const meetingsRepo = require('./repos/meetings');
const punktNotaterRepo = require('./repos/punktNotater');
const usersRepo = require('./repos/users');
const { kjoreplanTypeNavn } = require('./helpers');
const { lagOversetter } = require('./i18n');
const { verifiserLiveToken, verifiserChatToken, verifiserGjesteToken } = require('./liveAuth');
const gjestelenke = require('./gjestelenke');
const { harModul } = require('./moduler');
const { iDag } = require('./helpers');
const samtalerRepo = require('./repos/samtaler');
const standSync = require('./standSync');
const samtidig = require('./samtidig');
const intercom = require('./intercom');
const intercomRepo = require('./repos/intercom');
const planUtkast = require('./planUtkast');
const { harLovsang } = require('./tilganger');
const tenantsRepo = require('./repos/tenants');
const delt = require('./delt');
const { avvis, oppgrader } = require('./wsAvslag');

// Hvilke websocket-klienter som følger med på hvilket møte
const klienterPerMote = new Map(); // moteId -> Set<ws>

// Chatten er nøklet på PERSON, ikke på samtale: du skal få melding om en ny
// samtale du nettopp ble lagt til i, uten å måtte være «inne i» den først.
// Én person kan ha flere faner åpne, derfor et sett.
const chatKlienter = new Map(); // userId -> Set<ws>

function settOpp(server) {
    const wss = new WebSocketServer({ noServer: true });
    intercom.startTimere();
    // Rollen og statusen til dem som er koblet til live og chat (v1.83.1), som intercomen gjør: en som blir møteleder, ser en
    // kjøreplan som er utkast uten å laste siden på nytt, og en som deaktiveres, kobles fra. Før ble de lest bare ved oppkobling.
    setInterval(() => {
        sjekkTilkoblede().catch((feil) => console.error('Live: sjekken av tilkoblede feilet:', feil.message));
    }, Number(process.env.LIVE_SJEKK_MS) || 60000).unref();

    // Cloudflare kutter en stille tilkobling etter 100 sekunder (v1.64.5). Live-visningen er stille lenge
    // mellom hvert punkt, og selv om sidene kobler til igjen, kan en oppdatering komme i det hullet.
    // Nettleseren svarer på ping av seg selv, så sidene merker ingenting.
    setInterval(() => {
        for (const klient of wss.clients) {
            if (klient.readyState === klient.OPEN) klient.ping();
        }
    }, Number(process.env.WS_HJERTESLAG_MS) || 30000).unref();

    server.on('upgrade', (req, socket, head) => {
        // Node tar bort sin egen feilbehandler fra socketen ved en oppgradering, og `ws` setter sin først i handleUpgrade,
        // etter at vi har ventet på databasen. Bryter klienten tilkoblingen i det hullet (en telefon som bytter nett, eller
        // noen som gjør det med vilje), blir feilen et ufanget unntak som tar ned HELE prosessen, for alle kundene (v1.70.1).
        socket.on('error', () => socket.destroy());
        oppkobling(wss, req, socket, head).catch((feil) => {
            console.error('WebSocket: oppkoblingen feilet:', feil && feil.message);
            avvis(socket, 500);
        });
    });

    return wss;
}

/**
 * Én oppkobling til /ws/live, /ws/chat eller /ws/intercom. Hvert nei er et HTTP-svar (`avvis`, src/wsAvslag.js),
 * aldri bare en lukket socket: nginx tok ut begge prosessene på det (v1.102.1).
 */
async function oppkobling(wss, req, socket, head) {
    let url;
    try {
        url = new URL(req.url, 'http://localhost');
    } catch {
        return avvis(socket, 400);
    }
    // Intercom (v1.81) har sin egen WebSocket-server med lav grense på meldingsstørrelsen, se src/intercom.js.
    if (url.pathname === '/ws/intercom') {
        return intercom.haandter(req, socket, head, url);
    }
    if (url.pathname === '/ws/chat') {
        const verifisertChat = verifiserChatToken(url.searchParams.get('token') || '');
        if (!verifisertChat) return avvis(socket, 401);
        oppgrader(wss, req, socket, head, (ws) => {
            ws.userId = verifisertChat.userId;
            ws.tenantId = verifisertChat.tenantId;
            ws.chat = true;
            if (!chatKlienter.has(ws.userId)) chatKlienter.set(ws.userId, new Set());
            chatKlienter.get(ws.userId).add(ws);
            // Samtidig bruk per organisasjon (v1.60, se src/samtidig.js).
            const frakoble = samtidig.koble(ws.tenantId);

            ws.on('close', () => {
                frakoble();
                const settet = chatKlienter.get(ws.userId);
                if (settet) {
                    settet.delete(ws);
                    if (settet.size === 0) chatKlienter.delete(ws.userId);
                }
            });
            ws.on('error', () => ws.close());

            // Eneste innkommende melding er «jeg skriver». Den lagres
            // aldri, og videresendes bare til folk som faktisk er med i
            // samtalen — deltakelsen sjekkes her, ikke i tokenet.
            ws.on('message', async (raa) => {
                let data;
                try { data = JSON.parse(raa.toString()); } catch { return; }
                if (data.type !== 'skriver' || !data.samtaleId) return;
                try {
                    if (!(await samtalerRepo.erDeltaker(data.samtaleId, ws.userId))) return;
                    const andre = (await samtalerRepo.deltakerIder(data.samtaleId))
                        .filter((u) => u !== ws.userId);
                    tilBrukere(andre, {
                        type: 'skriver',
                        samtaleId: Number(data.samtaleId),
                        userId: ws.userId,
                        navn: String(data.navn || '').slice(0, 80),
                    });
                } catch { /* en tapt skriveindikator er ikke verdt å krasje for */ }
            });
        });
        return;
    }
    // Det er ingen andre som tar imot oppkoblinger (før ble den stående åpen til nginx ga opp).
    if (url.pathname !== '/ws/live') return avvis(socket, 404);
    const token = url.searchParams.get('token') || '';
    const moteId = url.searchParams.get('id') || '';

    // Bare et vanlig tall: «012» ville passert tokenet (Number), men stått i en annen liste enn «12» og aldri fått oppdateringer.
    if (!/^[1-9]\d{0,9}$/.test(moteId)) return avvis(socket, 400);

    // Tokenet er personlig og møte-spesifikt (se src/liveAuth.js) —
    // erstatter den gamle delte nøkkelen, siden vi nå må vite HVEM som
    // kobler til (for å vise deres egne private notater).
    const verifisert = verifiserLiveToken(token, moteId);
    // En gjest (v1.109) har sitt eget token, bundet til møtet og lenkens avtrykk (src/liveAuth.js).
    const gjest = verifisert ? null : verifiserGjesteToken(token, moteId);
    if (!verifisert && !gjest) return avvis(socket, 401);

    let moteMedTenant;
    try {
        moteMedTenant = await meetingsRepo.hentForWs(moteId);
    } catch {
        return avvis(socket, 503);
    }
    if (!moteMedTenant) return avvis(socket, 404);

    if (gjest) {
        // Lenken må finnes, ha det samme avtrykket (ikke byttet eller slått av) og virke i dag, og organisasjonen må ha
        // Kjøreplan og ikke være en demo (gjestesiden er stengt der). Det samme sjekkes hvert minutt (sjekkTilkoblede).
        let lenke = null;
        let gjesteTenant = null;
        try {
            lenke = await meetingsRepo.gjestelenkeFor(moteMedTenant.tenantId, moteId);
            gjesteTenant = await tenantsRepo.hentTenantVedId(moteMedTenant.tenantId);
        } catch {
            return avvis(socket, 503);
        }
        if (!gjesteLenkeGjelder(lenke, gjest.avtrykk) || !gjesteTenant || gjesteTenant.demo || !harModul(gjesteTenant, 'kjoreplan')) {
            return avvis(socket, 403);
        }
        return oppgrader(wss, req, socket, head, (ws) => {
            ws.gjest = true;
            ws.avtrykk = gjest.avtrykk;
            kobleTilMotet(ws, moteId, moteMedTenant, { userId: null, sprak: gjest.sprak, rolle: 'gjest', lovsang: false });
        });
    }

    // Tokenet beviser HVEM du er og HVILKET møte det gjelder, men ikke at
    // de to hører sammen. Rutene som utsteder token er tenant-scopet, så
    // et token på tvers av organisasjoner kan ikke skaffes gjennom appen
    // i dag — men den garantien ligger et helt annet sted i koden enn
    // her. Uten denne sjekken ville isolasjonen på live-visningen hvile
    // på at ingen fremtidig rute noen gang utsteder token løsere.
    // Slår samtidig opp brukerens språkvalg (sprak) — samme spørring som
    // uansett måtte kjøres for medlemskapssjekken, se kommentaren over.
    // Uten dette ble kjøreplan-typenavnene («Sang», «Tale» ...) som sendes
    // over WS ALLTID på norsk, uavhengig av brukerens faktiske språk —
    // i motsetning til resten av siden, som er korrekt oversatt.
    let bruker = null;
    let tenant = null;
    try {
        bruker = await usersRepo.finn(moteMedTenant.tenantId, verifisert.userId);
        // Modulene, for Lovsang (v1.106).
        tenant = await tenantsRepo.hentTenantVedId(moteMedTenant.tenantId);
    } catch {
        return avvis(socket, 503);
    }
    // Også statusen (v1.83.1): tokenet varer i seks timer, så en deaktivert person kunne ellers koblet til igjen.
    if (!bruker || bruker.status !== 'active') return avvis(socket, 403);

    oppgrader(wss, req, socket, head, (ws) => {
        // Kjøreplanen som utkast (v1.82): bare møteredigerere ser den før den er publisert, og Lovsang (v1.106).
        kobleTilMotet(ws, moteId, moteMedTenant, { userId: verifisert.userId, sprak: bruker.sprak, rolle: bruker.rolle, lovsang: harLovsang(bruker, tenant) });
    });
}

/** Virker gjestens lenke (v1.109): finnes, samme avtrykk som tokenet, og gyldig i dag (norsk dato)? */
function gjesteLenkeGjelder(lenke, avtrykk) {
    return !!lenke && gjestelenke.avtrykk(lenke.nokkel) === avtrykk && gjestelenke.erGyldig(lenke.dato, iDag());
}

/** En tilkobling til live, for en person eller en gjest (v1.109): lista over møtets klienter, samtidig bruk, første status. */
function kobleTilMotet(ws, moteId, moteMedTenant, { userId, sprak, rolle, lovsang }) {
    ws.moteId = moteId;
    ws.tenantId = moteMedTenant.tenantId;
    ws.userId = userId;
    ws.sprak = sprak;
    ws.rolle = rolle;
    ws.lovsang = lovsang;
    if (!klienterPerMote.has(moteId)) {
        klienterPerMote.set(moteId, new Set());
    }
    klienterPerMote.get(moteId).add(ws);
    // Samtidig bruk per organisasjon (v1.60, se src/samtidig.js).
    const frakoble = samtidig.koble(moteMedTenant.tenantId);

    ws.on('close', () => {
        frakoble();
        const settet = klienterPerMote.get(moteId);
        if (settet) {
            settet.delete(ws);
            if (settet.size === 0) klienterPerMote.delete(moteId);
        }
        // Var denne fanen lederen for Notestativ-sidesynken, slippes
        // ledelsen automatisk — ellers ville resten av bandet stått
        // fast på siste side for alltid fordi ingen kan ta over.
        const forVarSomLeder = standSync.hent(moteId);
        if (forVarSomLeder && forVarSomLeder.lederUserId === ws.userId) {
            standSync.fjernHvisLeder(moteId, ws.userId);
            kringkastOppdatering(moteId).catch(() => {});
        }
    });
    ws.on('error', () => ws.close());

    // .catch() som i kringkastOppdatering — feiler DB-oppslaget av det
    // private notatet her, skal klienten stå igjen med en åpen socket
    // og få neste kringkasting, ikke gi en ufanget avvisning.
    sendStatusTil(ws, moteMedTenant).catch((feil) => {
        console.error('Klarte ikke sende første live-status:', feil.message);
    });
}

/** Se setInterval i settOpp. Eksportert for testene. */
async function sjekkTilkoblede() {
    const alle = [];
    for (const settet of klienterPerMote.values()) for (const ws of settet) alle.push(ws);
    for (const settet of chatKlienter.values()) for (const ws of settet) alle.push(ws);
    const perTenant = new Map();
    // Gjestene (v1.109) har ingen person: de sjekkes mot lenken (under).
    const gjester = alle.filter((ws) => ws.gjest);
    for (const ws of alle) {
        if (!ws.tenantId || ws.gjest) continue;
        if (!perTenant.has(ws.tenantId)) perTenant.set(ws.tenantId, new Set());
        perTenant.get(ws.tenantId).add(ws.userId);
    }
    const endrede = new Set();
    for (const [tenantId, ider] of perTenant) {
        const personer = await intercomRepo.hentPersoner(tenantId, [...ider]);
        // Lovsang (v1.106) avhenger også av modulene.
        const tenant = await tenantsRepo.hentTenantVedId(tenantId);
        for (const ws of alle) {
            if (ws.tenantId !== tenantId || ws.gjest) continue;
            const p = personer.get(ws.userId);
            if (!p || p.status !== 'active') {
                try { ws.close(4001); } catch { /* lukket */ }
            } else if (!ws.chat && (p.rolle !== ws.rolle || harLovsang(p, tenant) !== ws.lovsang)) {
                ws.rolle = p.rolle;
                ws.lovsang = harLovsang(p, tenant);
                endrede.add(ws);
            }
        }
    }
    // En gjest mister live når lenken er slått av, byttet eller utløpt (v1.109). 4001: siden laster seg på nytt (sanntid.js)
    // og viser at lenken ikke virker lenger.
    const lenker = new Map();
    for (const ws of gjester) {
        const nokkel = `${ws.tenantId}:${ws.moteId}`;
        if (!lenker.has(nokkel)) lenker.set(nokkel, await meetingsRepo.gjestelenkeFor(ws.tenantId, ws.moteId));
        if (!gjesteLenkeGjelder(lenker.get(nokkel), ws.avtrykk)) {
            try { ws.close(4001); } catch { /* lukket */ }
        }
    }
    const perMote = new Map();
    for (const ws of endrede) {
        if (!perMote.has(ws.moteId)) perMote.set(ws.moteId, await meetingsRepo.hentForWs(ws.moteId));
        const mote = perMote.get(ws.moteId);
        if (mote) sendStatusTil(ws, mote).catch(() => {});
    }
}

async function sendStatusTil(ws, moteMedTenant) {
    if (ws.readyState !== 1 /* OPEN */) return;
    const status = await byggStatus(moteMedTenant, ws.userId, ws.sprak, ws.rolle, ws.lovsang);
    ws.send(JSON.stringify(status));
}

/**
 * Sender KUN Notestativets leder/følger-posisjon, uten å bygge full status.
 *
 * Når lederen ruller gjennom et akkordark kommer det flere oppdateringer i
 * sekundet. Full `kringkastOppdatering` gjør ett databaseoppslag for møtet
 * pluss ett per tilkoblet klient (private notater) — helt uforsvarlig å kjøre
 * i den takten. Denne rører ikke databasen i det hele tatt.
 *
 * Meldingen er merket med `type` slik at live-visningen kan se bort fra den:
 * uten det ville moteLive.ejs tolket en melding uten `aktivt` som «møtet har
 * ikke startet» og tømt skjermen midt i en sang.
 */
function kringkastStandSide(moteId) {
    // De andre prosessene (v1.95, src/delt.js) sender til sine.
    delt.publiser('standSide', { moteId: String(moteId) });
    standSideHer(moteId);
}
function standSideHer(moteId) {
    const settet = klienterPerMote.get(String(moteId));
    if (!settet || settet.size === 0) return;
    const melding = JSON.stringify({ type: 'standSide', standSide: standSync.hent(moteId) });
    for (const klient of settet) {
        // En gjest (v1.109) har ikke notestativet, og meldingen har lederens navn og id.
        if (klient.gjest) continue;
        if (klient.readyState === 1 /* OPEN */) {
            try { klient.send(melding); } catch { /* klienten er på vei ned */ }
        }
    }
}

/** Kalles fra kontrollsiden når aktivt punkt endres — pusher til alle som ser på dette møtet. */
async function kringkastOppdatering(moteId) {
    delt.publiser('live', { moteId: String(moteId) });
    await oppdateringHer(moteId);
}
async function oppdateringHer(moteId) {
    const settet = klienterPerMote.get(String(moteId));
    if (!settet || settet.size === 0) return;
    const moteMedTenant = await meetingsRepo.hentForWs(moteId);
    if (!moteMedTenant) return;
    // Hver klient får sin EGEN versjon av statusen (med sitt eget private
    // notat på det aktive punktet) — kan ikke sende én delt melding til alle.
    for (const klient of settet) {
        sendStatusTil(klient, moteMedTenant).catch(() => {});
    }
}

async function byggStatus(mote, userId, sprak, rolle, lovsang = false) {
    const t = lagOversetter(sprak);
    if (!mote) {
        return { feil: t('feilside.mote') };
    }
    // Ikke publisert (v1.82, src/planUtkast.js): ingen punkter, bare beskjeden. Live-visningen og sceneklokka viser den.
    // En gjest (v1.109, src/gjestelenke.js) får det et medlem ser, uten noe som hører til personer: ingen notater (egne eller
    // delte), roller, beskjed til scenen eller notestativets side.
    const erGjest = rolle === 'gjest';
    if (planUtkast.erSkjult(mote, rolle, false, lovsang)) {
        return {
            planSkjult: true, aktivtPunktId: null, del: mote.del || 'mote', start: mote.start || null, mineRolleIder: [],
            kjoreplan: [], aktivt: null, neste: null, standSide: null,
            // Beskjeden på sceneklokka (v1.97) gjelder også mens kjøreplanen er et utkast.
            sceneBeskjed: erGjest ? null : mote.sceneBeskjed || null,
        };
    }
    const indeks = mote.kjoreplan.findIndex((k) => k.id === mote.aktivtPunktId);
    // En bolk som fikk innhold mens den gikk (v1.106): den vises, og står foran sitt første punkt.
    const bolkIGang = indeks === -1 && mote.aktivBolk ? mote.aktivBolk : null;
    const aktivt = indeks !== -1 ? mote.kjoreplan[indeks] : bolkIGang;
    let neste = null;
    if (bolkIGang) {
        neste = mote.kjoreplan.find((k) => k.id === bolkIGang.forsteId) || null;
    } else if (aktivt) {
        if (mote.kjoreplan[indeks + 1]) neste = mote.kjoreplan[indeks + 1];
        // Det siste punktet i øvelsen: møtet kommer etter (v1.75).
        else if (mote.forsteIMotet) neste = mote.forsteIMotet;
    } else if (mote.kjoreplan.length > 0) {
        neste = mote.kjoreplan[0];
    }

    // Hele kjøreplanen sendes med, ikke bare det aktive punktet. Listevisningen
    // ble tidligere bygget ÉN gang server-side ved sidelasting, og sto derfor
    // tom for alltid hvis man åpnet live-visningen før kjøreplanen var laget —
    // mens «nå»-visningen fylte seg fint, siden den alltid har kommet herfra.
    // Egne notater med delingen, og det ANDRE har delt med denne personen (v1.88). Hvem som får se et delt notat,
    // står i spørringen i repos/punktNotater.js: statusen bygges per tilkobling, så ingen får andres private notater.
    const [egne, delte] = erGjest ? [{ perPunkt: {}, husket: null }, {}] : await Promise.all([
        punktNotaterRepo.hentEgneMedDeling(mote.tenantId, userId, mote.id),
        punktNotaterRepo.hentDelteForLeser(mote.tenantId, userId, mote.id),
    ]);
    const mineNotater = {};
    for (const [punktId, n] of Object.entries(egne.perPunkt)) mineNotater[punktId] = n.notat;
    const mittNotat = aktivt ? mineNotater[aktivt.id] || '' : '';
    // Hvem notatet på det aktive punktet deles med. Uten notat: det huskede valget, som et nytt notat herfra får.
    const minDeling = aktivt && !erGjest ? egne.perPunkt[aktivt.id] || egne.husket : null;

    // Rollene DENNE brukeren er satt opp på i møtet. Sendes med slik at
    // klienten kan slå «vis kun mine punkter» av og på uten å spørre serveren
    // på nytt — dataene er de samme uansett, hele kjøreplanen er allerede
    // synlig for alle med tilgang til møtet.
    const mineRolleIder = erGjest ? [] : (mote.tildelinger || [])
        .filter((tl) => tl.userId === userId)
        .map((tl) => tl.roleId);

    return {
        aktivtPunktId: mote.aktivtPunktId,
        // Beskjeden på sceneklokka (v1.97, src/sceneBeskjed.js). Sceneklokka viser den; live-visningen bruker den ikke.
        sceneBeskjed: erGjest ? null : mote.sceneBeskjed || null,
        // Møtet eller øvelsen før det (v1.75), og når det begynner. Lista under er den som kjøres.
        del: mote.del || 'mote',
        start: mote.start || null,
        mineRolleIder,
        kjoreplan: mote.kjoreplan.map((k) => ({
            id: k.id,
            tittel: k.tittel,
            type: kjoreplanTypeNavn(k.type, t),
            typeKey: k.type,
            notat: k.notat || null,
            varighetMin: k.varighetMin || null,
            rolleIder: erGjest ? [] : k.rolleIder || [],
            rolleNavn: erGjest ? [] : k.rolleNavn || [],
            mittNotat: mineNotater[k.id] || null,
            delteNotater: delte[k.id] || [],
            // Bolken punktet står i (v1.106): { id, tittel, nr, antall }, vist over punktet.
            bolk: k.bolk || null,
        })),
        aktivt: aktivt
            ? {
                  id: aktivt.id,
                  tittel: aktivt.tittel,
                  type: kjoreplanTypeNavn(aktivt.type, t),
                  typeKey: aktivt.type,
                  notat: aktivt.notat,
                  varighetMin: aktivt.varighetMin || null,
                  startetAt: mote.aktivtPunktStartetAt,
                  mittNotat: mittNotat || null,
                  delteNotater: delte[aktivt.id] || [],
                  minDeling: minDeling ? { alle: minDeling.alle, roller: minDeling.rolleNavn } : null,
                  bolk: aktivt.bolk || null,
              }
            : null,
        // typeKey er den rå DB-verdien ('sang','tale',...), uavhengig av
        // språk — brukes til å velge riktig emoji/ikon klient-side (se
        // typeIkon()/typeIkonStand()), som IKKE kan gjøres ved å matche mot
        // den oversatte visningsteksten i `type` når den kan komme i hvilket
        // som helst av appens 8 språk.
        neste: neste ? { tittel: neste.tittel, type: kjoreplanTypeNavn(neste.type, t), typeKey: neste.type, bolk: neste.bolk || null } : null,
        // Notestativ sin leder/følger-sidetilstand — se src/standSync.js.
        // Tas med i SAMME statusmelding som alt annet (i stedet for en egen
        // kanal), slik at både live-visningen (som bare ignorerer feltet) og
        // Notestativet leser fra én og samme kringkasting.
        standSide: erGjest ? null : standSync.hent(mote.id),
    };
}

/**
 * Sender en melding til alle åpne faner hos de oppgitte personene.
 *
 * Kalleren har alltid slått opp mottakerne fra `samtale_deltakere` først —
 * denne funksjonen gjør ingen tilgangssjekk selv, og skal aldri kalles med
 * en liste som ikke kommer derfra.
 */
function tilBrukere(brukerIder, melding) {
    delt.publiser('chat', { brukerIder, melding });
    chatHer(brukerIder, melding);
}
function chatHer(brukerIder, melding) {
    const tekst = JSON.stringify(melding);
    for (const userId of brukerIder) {
        const settet = chatKlienter.get(Number(userId));
        if (!settet) continue;
        for (const ws of settet) {
            if (ws.readyState === 1 /* OPEN */) {
                try { ws.send(tekst); } catch { /* lukket under utsending */ }
            }
        }
    }
}

/** Sanntidsvarsel om noe som skjedde i én samtale. */
async function kringkastSamtale(samtaleId, melding, utenomUserId) {
    try {
        const mottakere = (await samtalerRepo.deltakerIder(samtaleId))
            .filter((u) => u !== utenomUserId);
        tilBrukere(mottakere, { ...melding, samtaleId: Number(samtaleId) });
    } catch (feil) {
        console.error('Klarte ikke kringkaste samtale:', feil.message);
    }
}

// Fra de andre prosessene (v1.95): det samme til egne tilkoblinger.
delt.lytt('live', (d) => oppdateringHer(d.moteId));
delt.lytt('standSide', (d) => standSideHer(d.moteId));
delt.lytt('chat', (d) => { if (Array.isArray(d.brukerIder)) chatHer(d.brukerIder, d.melding); });

/** Ved avslutning (en ny versjon): alle lukkes med 1012, så sidene kobler til igjen i en annen prosess. */
function avslutt() {
    intercom.avslutt();
    for (const settet of [...klienterPerMote.values(), ...chatKlienter.values()]) {
        for (const ws of settet) try { ws.close(1012); } catch { /* lukket */ }
    }
}

module.exports = { avslutt, settOpp, kringkastOppdatering, kringkastStandSide, tilBrukere, kringkastSamtale, byggStatus, sjekkTilkoblede };

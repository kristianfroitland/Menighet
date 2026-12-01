/**
 * Utgavene av Lys til nedlastingssiden (v1.100, ROADMAP Fase 7 trinn 5): `showflow.church/lys`. Leses fra Lys' egen
 * oppdateringsside (`config.lysUtgaverUrl`, lys.wlg.no/api/utgaver), som bare viser signerte, publiserte utgaver.
 *
 * Fire ting å vite:
 *  1. Kaster aldri. Svarer siden ikke, eller er svaret rart, er begge plattformene null, og siden lenker til lys.wlg.no.
 *  2. Bare filer på SAMME vert som utgavelista slippes gjennom (`url` må begynne med opprinnelsen): showflow.church sender
 *     besøkeren dit (/lys/last-ned/:plattform), og skal aldri sende noen til en annen vert fordi en liste sa det.
 *  3. Hurtigbuffer i minnet per prosess: `BUFFER_MS` etter et godt svar, `FEIL_BUFFER_MS` etter en feil. Samtidige kall
 *     deler den samme hentingen.
 *  4. Mac: den nyeste stabile. Windows: den nyeste stabile eller forhåndsversjonen (Windows-utgaven er en forhåndsversjon).
 *  5. `kjentUtgiver`: lys.wlg.no setter `verifiedPublisher` (utgiverens navn) bare når Authenticode-signaturen er kontrollert.
 *     Til da sier siden at Windows kan advare om en ukjent utgiver (v1.102).
 */
const { config } = require('./config');

const BUFFER_MS = 10 * 60 * 1000;
const FEIL_BUFFER_MS = 60 * 1000;
const TIDSFRIST_MS = 5000;
const MAKS_BYTES = 1024 * 1024;

let buffer = { til: 0, verdi: null };
let henter = null;

function opprinnelse() {
    try {
        return new URL(config.lysUtgaverUrl).origin;
    } catch {
        return null;
    }
}

/** Den nyeste for hver plattform, bare med det siden trenger. */
function velg(liste, origin) {
    const gyldig = (u) => u && typeof u === 'object' && typeof u.url === 'string' && origin && u.url.startsWith(`${origin}/`)
        && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(String(u.version)) && Number.isInteger(u.build);
    const nyest = (passer) => liste.filter((u) => gyldig(u) && passer(u)).sort((a, b) => b.build - a.build)[0] || null;
    const vis = (u) => u && {
        versjon: u.version,
        bygg: u.build,
        url: u.url,
        bytes: Number.isFinite(Number(u.bytes)) && Number(u.bytes) > 0 ? Number(u.bytes) : null,
        sha256: /^[a-f0-9]{64}$/.test(String(u.sha256 || '')) ? u.sha256 : null,
        forhandsversjon: u.channel === 'preview',
        minimumMacos: /^\d{1,2}(\.\d{1,2})?$/.test(String(u.minimumMacos || '')) ? String(u.minimumMacos).replace(/\.0$/, '') : null,
        minimumWindows: /^\d{1,2}$/.test(String(u.minimumWindows || '')) ? String(u.minimumWindows) : null,
        kjentUtgiver: typeof u.verifiedPublisher === 'string' && u.verifiedPublisher.trim() !== '',
    };
    return {
        mac: vis(nyest((u) => u.platform === 'macos' && u.channel === 'stable')),
        windows: vis(nyest((u) => u.platform === 'windows' && ['stable', 'preview'].includes(u.channel))),
    };
}

async function hentFraSiden() {
    const origin = opprinnelse();
    const tom = { mac: null, windows: null, side: origin ? `${origin}/` : null };
    if (!origin) return tom;
    try {
        const svar = await fetch(config.lysUtgaverUrl, { signal: AbortSignal.timeout(TIDSFRIST_MS), redirect: 'error', headers: { accept: 'application/json' } });
        if (!svar.ok) return tom;
        const tekst = await svar.text();
        if (tekst.length > MAKS_BYTES) return tom;
        const data = JSON.parse(tekst);
        const liste = Array.isArray(data) ? data : Array.isArray(data && data.utgaver) ? data.utgaver : [];
        return { ...velg(liste, origin), side: tom.side };
    } catch (e) {
        console.warn('Fikk ikke hentet utgavene av Lys:', e.message);
        return tom;
    }
}

/** { mac, windows, side }: den nyeste utgaven for hver plattform (eller null), og adressen til Lys' egen side. */
async function hent() {
    if (buffer.verdi && Date.now() < buffer.til) return buffer.verdi;
    if (!henter) {
        henter = hentFraSiden().then((verdi) => {
            buffer = { til: Date.now() + (verdi.mac || verdi.windows ? BUFFER_MS : FEIL_BUFFER_MS), verdi };
            return verdi;
        }).finally(() => { henter = null; });
    }
    return henter;
}

/** Bare til testene. */
function tomBuffer() {
    buffer = { til: 0, verdi: null };
}

module.exports = { hent, velg, tomBuffer, BUFFER_MS, FEIL_BUFFER_MS };

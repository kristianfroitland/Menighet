/**
 * Helsesjekken på /healthz (v1.61): 200 «ok» bare når databasen svarer, ellers 503.
 *
 * Vaktbikkja i Nodedash spør hvert minutt og varsler ved 5xx. Før svarte /healthz «ok»
 * så lenge prosessen levde — også når databasen var borte og hver eneste side ga 500,
 * så det viktigste utfallet ble aldri meldt. Nodedash' egen sjekk ved utrulling ser
 * bare om porten svarer, så en 503 her stopper ingen utrulling.
 *
 * Svaret huskes i `hurtigbufferMs`, så en flom av forespørsler blir høyst én spørring
 * per periode, og en database som henger gir 503 etter `tidsgrenseMs` i stedet for at
 * forespørselen blir hengende (vaktbikkja gir opp etter 10 s).
 */
function lagHelsesjekk({ sporring, tidsgrenseMs = 3000, hurtigbufferMs = 2000, naa = Date.now }) {
    let sist = null; // { tid, ok }
    let pagaende = null;

    async function sjekk() {
        let tidtaker;
        try {
            await Promise.race([
                sporring(),
                new Promise((_, avvis) => {
                    tidtaker = setTimeout(() => avvis(new Error(`ingen svar på ${tidsgrenseMs} ms`)), tidsgrenseMs);
                }),
            ]);
            return true;
        } catch (feil) {
            console.error('Helsesjekken: databasen svarer ikke:', feil.message);
            return false;
        } finally {
            clearTimeout(tidtaker);
        }
    }

    return async function helsesjekk(req, res) {
        if (!sist || naa() - sist.tid >= hurtigbufferMs) {
            // Samtidige forespørsler venter på den samme spørringen.
            if (!pagaende) {
                pagaende = sjekk().then((ok) => {
                    sist = { tid: naa(), ok };
                    pagaende = null;
                });
            }
            await pagaende;
        }
        res.set('Cache-Control', 'no-store');
        res.status(sist.ok ? 200 : 503).type('text/plain').send(sist.ok ? 'ok' : 'db');
    };
}

module.exports = { lagHelsesjekk };

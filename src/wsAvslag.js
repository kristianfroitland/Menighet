const http = require('http');

/**
 * Avslag på en WebSocket-oppkobling (v1.102.1): et kort HTTP-svar før socketen lukkes.
 *
 * Før ble socketen bare lukket (`socket.destroy()`). nginx regner en tilkobling som lukkes uten svar som en feil
 * på prosessen, prøver den samme forespørselen på neste prosess og tar dem ut: 29. nov 2026 (og 22. nov) svarte
 * showflow.church 502 i fem sekunder, på alt, fordi én nettleser koblet til live med et utgått token.
 * Nodedash 1.35.2 retter det i nginx (`max_fails=0`), men et svar er riktig uansett.
 *
 * Kodene: 400 ugyldig forespørsel (mangler eller feil møte-id), 401 ugyldig eller utgått token, 403 personen eller
 * organisasjonen har ikke (lenger) tilgang, 404 ukjent møte eller adresse, 503 databasen svarte ikke,
 * 500 noe uventet. Nettleseren viser ikke koden til siden (bare at tilkoblingen lukket seg), så sidene henter et
 * nytt token før hvert nytt forsøk (public/sanntid.js, public/intercom/klient.js).
 */

// Oppkoblinger som er gitt videre til `ws`. Da er 101 sendt, eller `ws` har svart selv: et HTTP-svar til er søppel.
const gittVidere = new WeakSet();

function avvis(socket, status) {
    if (!socket || socket.destroyed) return;
    if (gittVidere.has(socket) || !socket.writable) {
        socket.destroy();
        return;
    }
    const tekst = http.STATUS_CODES[status] || 'Error';
    // http.Server lar socketen stå halvåpen etter end(): en klient som aldri lukker sin side, ville holdt den. Derfor
    // lukkes den helt så snart svaret er skrevet ut (som `ws` gjør med sine egne avslag).
    socket.once('finish', () => socket.destroy());
    socket.end(`HTTP/1.1 ${status} ${tekst}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** `wss.handleUpgrade`, merket så et avslag etterpå bare lukker (se `gittVidere`). */
function oppgrader(wss, req, socket, head, ferdig) {
    gittVidere.add(socket);
    wss.handleUpgrade(req, socket, head, ferdig);
}

module.exports = { avvis, oppgrader };

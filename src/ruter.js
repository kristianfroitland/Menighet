const express = require('express');

/**
 * Express 4 fanger IKKE feil fra async-rutehandlere: kaster en handler (f.eks.
 * fordi en SQL-spørring feiler), blir avvisningen aldri sett av rammeverket,
 * res.send/redirect kjøres aldri, og klienten blir hengende til den selv gir
 * opp — uten feilside og uten spor annet enn en ufanget avvisning i loggen.
 * Det var en reell, verifisert bug: en ugyldig punktId i live-styringen ga
 * SQL-feil og en forespørsel som aldri svarte.
 *
 * lagRouter() returnerer en helt vanlig Express-router der get/post/use/...
 * automatisk pakker inn handlerne, slik at enhver feil (synkron eller async)
 * sendes videre til Express' feilhåndterer i server.js. Ett linjebytte per
 * rutefil (`express.Router()` → `lagRouter()`) i stedet for å måtte huske en
 * try/catch i alle 50+ handlere — det er lett å glemme én, og da er nettopp
 * den ruten den som henger.
 */

const METODER = ['get', 'post', 'put', 'patch', 'delete', 'all', 'use'];

function erRouter(fn) {
    // En montert sub-router er også en funksjon(req,res,next), men skal IKKE
    // pakkes inn — den håndterer sin egen stack og videresender feil selv.
    return typeof fn === 'function' && typeof fn.handle === 'function' && Array.isArray(fn.stack);
}

function pakkInn(fn) {
    if (Array.isArray(fn)) return fn.map(pakkInn);
    if (typeof fn !== 'function') return fn; // stier, regex, opsjoner
    if (erRouter(fn)) return fn;
    // Feilhåndterings-middleware har signaturen (feil, req, res, next) og må
    // beholde sine fire argumenter for at Express skal kjenne den igjen.
    if (fn.length === 4) return fn;

    return function (req, res, next) {
        try {
            const resultat = fn.call(this, req, res, next);
            if (resultat && typeof resultat.then === 'function') {
                resultat.catch(next);
                // Løftet gis IKKE videre til Express (v1.88). Express 5 sender selv en avvisning til next(), så feilen
                // gikk to ganger: først til feilsiden, så til Express' egen siste skanse, som river ned forbindelsen når
                // svaret er påbegynt. Med komprimering (alle nettlesere) var feilsiden ikke sendt ennå, og brukeren fikk
                // et brutt svar i stedet for «Noe gikk galt». Slik var det fra 1.73 (Express 5) til 1.87.
                return undefined;
            }
            return resultat;
        } catch (feil) {
            next(feil);
        }
    };
}

/**
 * Id-er i adressen er alltid tall (v1.88). Står det noe annet der, passer ikke ruten, og forespørselen går videre til
 * neste rute og til slutt «Fant ikke siden». Før ble `Number('abc')` til NaN, som mysql2 skriver rett inn i spørringen
 * («Unknown column 'NaN'»): feilsiden (og et feilvarsel) for noe som bare er en adresse som ikke finnes.
 * Express 5 har ikke lenger `/:id(\d+)`. Et nytt navn på en id i en adresse må inn her.
 */
const TALLPARAMETRE = ['id', 'punktId', 'vedleggId', 'meldingId', 'sangId', 'oppgaveId', 'arrId', 'rolleId', 'filId', 'bytteId', 'moteId', 'leveringId', 'kanalId', 'bolkId'];
const ER_ID = /^[1-9]\d{0,14}$/;

function lagRouter(opsjoner) {
    const router = express.Router(opsjoner);
    for (const metode of METODER) {
        const original = router[metode].bind(router);
        router[metode] = (...argumenter) => original(...argumenter.map(pakkInn));
    }
    for (const navn of TALLPARAMETRE) {
        router.param(navn, (req, res, next, verdi) => next(ER_ID.test(verdi) ? undefined : 'route'));
    }
    return router;
}

module.exports = { lagRouter, TALLPARAMETRE };

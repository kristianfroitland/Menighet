/**
 * Reglene for hvem som kan settes opp på hva.
 *
 * Ligger her, ikke i rutene, fordi bemanning nå skjer TO steder:
 * møteredigeringen (hele møtet på én gang) og bemanningsmatrisen (én rolle om
 * gangen). To kopier av disse reglene ville drifte fra hverandre, og
 * resultatet ville vært at matrisen tillot noe møtesiden nekter — eller
 * omvendt.
 *
 * Klienten sjekker det samme for å gi rask tilbakemelding, men det er dette
 * som er fasiten. Alt som kommer fra et skjema behandles som ugyldig til det
 * motsatte er vist.
 */

/**
 * Siler et ønsket sett med tildelinger.
 *
 * @param {{roleId:number,userId:number}[]} onskede — i den rekkefølgen de skal
 *   prioriteres.
 * @param {Set<number>} gyldigeUserIder — organisasjonens egne brukere. Uten
 *   denne kunne en id fra en annen kunde (eller den skjulte
 *   master-admin-raden) skrives inn i tildelinger.
 * @param {number[]} utilgjengelige — de som har meldt fravær den datoen.
 *
 * @returns {{tildelinger, antallOversett, oversettUserIder, dobbeltbookede}}
 *   `dobbeltbookede` er de som endte opp med mer enn én rolle. De er IKKE
 *   fjernet — se kommentaren i løkken.
 */
function siler(onskede, { gyldigeUserIder, utilgjengelige }) {
    const utilgjengeligSett = new Set(utilgjengelige || []);
    const settFor = new Set();
    const dobbeltbookede = new Set();
    const tildelinger = [];
    const oversettUserIder = [];
    // Samme rolle to ganger for samme person er alltid meningsløst.
    const parSettFor = new Set();

    for (const { roleId, userId } of onskede) {
        if (!gyldigeUserIder.has(userId)) continue;
        if (parSettFor.has(`${roleId}:${userId}`)) continue;
        if (utilgjengeligSett.has(userId)) {
            oversettUserIder.push(userId);
            continue;
        }

        // TO roller samme dag er LOV, men flagges.
        //
        // Før ble den andre rollen stille forkastet. Det virket riktig så
        // lenge det bare fantes hovedmøteroller — man kan ikke kjøre lyd og
        // stå i døra samtidig. Med søndagsskolen ved siden av stemmer det
        // ikke lenger: den samme personen kan godt ha en rolle i hovedmøtet
        // OG en i barneopplegget, og av og til dekker én person to poster i
        // søndagsskolen med vilje.
        //
        // Å blokkere det ville gjort at planen deres ikke lot seg legge inn.
        // Å tillate det i stillhet ville gjort en ekte tabbe usynlig. Derfor
        // tillates det, og kallstedet får vite hvem det gjelder.
        if (settFor.has(userId)) dobbeltbookede.add(userId);
        settFor.add(userId);
        parSettFor.add(`${roleId}:${userId}`);
        tildelinger.push({ roleId, userId });
    }

    return {
        tildelinger,
        antallOversett: oversettUserIder.length,
        oversettUserIder,
        dobbeltbookede: [...dobbeltbookede],
    };
}

/**
 * Hele møtets tildelinger, der ÉN rolle er byttet ut.
 *
 * Matrisen redigerer én celle om gangen, men `settTildelinger` skriver hele
 * møtet. Uten denne sammenslåingen ville lagring av én celle slettet
 * bemanningen på alle de andre rollene.
 *
 * Den redigerte rollen legges FØRST, slik at et navn som allerede står i en
 * annen rolle flyttes hit i stedet for å bli forkastet — det er nesten alltid
 * det brukeren mente da de huket det av.
 */
function medEnRolleErstattet(eksisterende, roleId, nyeUserIder) {
    const andre = eksisterende
        .filter((t) => t.roleId !== roleId)
        .map((t) => ({ roleId: t.roleId, userId: t.userId }));
    const denne = nyeUserIder.map((userId) => ({ roleId, userId }));
    return [...denne, ...andre];
}

module.exports = { siler, medEnRolleErstattet };

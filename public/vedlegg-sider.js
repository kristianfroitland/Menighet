'use strict';

document.querySelectorAll('.vedlegg-sider[data-sorter-url]').forEach((liste) => {
    const status = liste.nextElementSibling;
    let drar = null;
    let lagrer = false;

    const rader = () => Array.from(liste.children);

    function oppdaterRader() {
        const alle = rader();
        alle.forEach((rad, indeks) => {
            rad.querySelector('[data-vedlegg-side]').textContent = liste.dataset.sideMal
                .replace('{i}', indeks + 1).replace('{n}', alle.length);
            rad.querySelector('[data-vedlegg-flytt="-1"]').setAttribute('aria-disabled', String(lagrer || indeks === 0));
            rad.querySelector('[data-vedlegg-flytt="1"]').setAttribute('aria-disabled', String(lagrer || indeks === alle.length - 1));
        });
    }

    function gjenopprett(forrige) {
        const fokus = document.activeElement;
        liste.append(...forrige);
        if (liste.contains(fokus)) fokus.focus({ preventScroll: true });
    }

    async function lagre(forrige) {
        const naa = rader();
        if (naa.every((rad, indeks) => rad === forrige[indeks])) return;

        lagrer = true;
        liste.setAttribute('aria-busy', 'true');
        oppdaterRader();
        status.classList.remove('vedlegg-side-feil');
        status.textContent = liste.dataset.lagrer;
        try {
            const svar = await fetch(liste.dataset.sorterUrl, {
                method: 'POST',
                body: new URLSearchParams({
                    csrf: liste.dataset.csrf,
                    rekkefolge: naa.map((rad) => rad.dataset.vedleggId).join(','),
                }),
            });
            if (!svar.ok || (await svar.json()).ok !== true) throw new Error();
            status.textContent = liste.dataset.lagret;
        } catch {
            gjenopprett(forrige);
            status.classList.add('vedlegg-side-feil');
            status.textContent = liste.dataset.lagringFeilet;
        } finally {
            lagrer = false;
            liste.removeAttribute('aria-busy');
            oppdaterRader();
        }
    }

    liste.addEventListener('click', (e) => {
        const knapp = e.target.closest('[data-vedlegg-flytt]');
        if (!knapp || drar || knapp.getAttribute('aria-disabled') === 'true') return;
        const rad = knapp.closest('.vedlegg-rad');
        const forrige = rader();
        const retning = Number(knapp.dataset.vedleggFlytt);
        const nabo = forrige[forrige.indexOf(rad) + retning];
        liste.insertBefore(rad, retning < 0 ? nabo : nabo.nextElementSibling);
        knapp.focus({ preventScroll: true });
        lagre(forrige);
    });

    liste.addEventListener('pointerdown', (e) => {
        const handtak = e.target.closest('.dra-handtak');
        if (!handtak || drar || lagrer || e.button !== 0) return;
        const rad = handtak.closest('.vedlegg-rad');
        drar = { rad, forrige: rader(), peker: e.pointerId };
        rad.classList.add('drar');
        liste.setPointerCapture(e.pointerId);
        e.preventDefault();
    });

    liste.addEventListener('pointermove', (e) => {
        if (!drar || drar.peker !== e.pointerId) return;
        const over = rader().find((rad) => {
            if (rad === drar.rad) return false;
            const boks = rad.getBoundingClientRect();
            return e.clientY >= boks.top && e.clientY <= boks.bottom;
        });
        if (!over) return;
        const boks = over.getBoundingClientRect();
        const foran = e.clientY < boks.top + boks.height / 2 ? over : over.nextElementSibling;
        if (foran === drar.rad || foran === drar.rad.nextElementSibling) return;
        liste.insertBefore(drar.rad, foran);
        oppdaterRader();
    });

    function avslutt(e) {
        if (!drar || drar.peker !== e.pointerId) return;
        const { rad, forrige } = drar;
        drar = null;
        rad.classList.remove('drar');
        if (e.type === 'pointerup') {
            lagre(forrige);
        } else {
            gjenopprett(forrige);
            oppdaterRader();
        }
    }

    liste.addEventListener('pointerup', avslutt);
    liste.addEventListener('pointercancel', avslutt);
    liste.addEventListener('lostpointercapture', avslutt);
});

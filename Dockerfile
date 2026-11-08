# Showflow i en container (v1.72). Produksjonen kjører i Nodedash, ikke denne. Fila er for å kunne flytte
# appen til et annet sted (Coolify, en egen server) uten å finne opp oppsettet på nytt.
#
# Ingen av avhengighetene er bygget for maskinen (bcryptjs, mysql2, pdfkit og sql.js er ren JavaScript eller
# WebAssembly), så et vanlig slankt Node-image holder. Node 20 er et krav: node-ical og fetch i smtp2go.js.
FROM node:20-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

# Avhengighetene først, så Docker kan gjenbruke laget når bare koden endres. npm ci følger låsefila nøyaktig.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .

# Opplastinger (noter, øvingsspor, designfiler, bilder) ligger i uploads/ ved siden av server.js, eller i
# UPLOADS_MAPPE. Den må overleve en ny utrulling: koble den til et volum.
RUN mkdir -p /app/uploads && chown -R node:node /app/uploads
VOLUME ["/app/uploads"]

# Appen trenger ingen root-rettigheter.
USER node

ENV PORT=3000
EXPOSE 3000

# /healthz svarer 503 når databasen ikke svarer (src/helsesjekk.js).
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Migreringene først, som «Kommando før start» i Nodedash. De kjører bare det som ikke er kjørt (_migrations).
CMD ["sh", "-c", "node scripts/migrate.js && exec node server.js"]

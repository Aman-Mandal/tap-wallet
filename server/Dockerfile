# tap devnet sponsor. Node 22.18+ runs the TypeScript directly (type stripping) and has node:sqlite built in.
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
RUN mkdir -p /app/data && chown -R node:node /app
USER node
ENV DB_PATH=/app/data/sponsor.db PORT=8787
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=10s --start-period=20s CMD wget -qO- http://127.0.0.1:8787/health >/dev/null || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.ts"]

# Haul It All Pros dispatch app. Node 22 (node:sqlite is built in).
FROM node:22-bookworm-slim
WORKDIR /app
# tar is used by the backup download; the slim image already has it.
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/var/data \
    COOKIE_SECURE=1
# Render mounts the persistent disk at /var/data. Locally: docker run -v "$PWD/data:/var/data" ...
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
RUN mkdir -p /root/.ssh && chmod 0700 /root/.ssh
CMD ["node", "server/start.js"]

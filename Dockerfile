FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY . .
RUN mkdir -p /data && chown -R node:node /data /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 DB_PATH=/data/dispatch.sqlite
USER node
VOLUME ["/data"]
EXPOSE 8080
CMD ["node", "server/start.mjs"]

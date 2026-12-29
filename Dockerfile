FROM node:26-alpine AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci
# The web app also imports from server/src.
COPY . .
RUN npm run build --workspace web

FROM node:26-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --workspace server --omit=dev && npm cache clean --force
COPY server/db server/db
COPY server/src server/src
COPY samples samples
COPY --from=web /app/web/dist web/dist
USER node
CMD ["node", "server/src/main.ts"]

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY core/package.json core/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci
COPY . .
RUN npm run build -w web && npm run build -w server

FROM node:22-alpine
WORKDIR /app
COPY --from=build /app/server/dist/main.js ./main.mjs
COPY --from=build /app/web/dist ./www
ENV NODE_ENV=production STATIC_DIR=/app/www PORT=8081
USER node
EXPOSE 8081
CMD ["node", "main.mjs"]

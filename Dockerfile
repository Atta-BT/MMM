FROM node:22-alpine

ENV NODE_ENV=production \
    APP_TZ=Asia/Bangkok \
    TZ=Asia/Bangkok \
    DATA_DIR=/app/data \
    PORT=3000 \n    HOST=0.0.0.0

RUN apk add --no-cache tzdata

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
COPY assets ./assets

# โฟลเดอร์เก็บฐานข้อมูล (ผูกกับ volume ใน docker-compose)
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node

EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/health || exit 1

CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]

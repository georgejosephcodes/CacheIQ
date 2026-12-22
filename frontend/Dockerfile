FROM node:22-slim

WORKDIR /app

COPY package.json server.js ./
COPY public ./public

USER node

EXPOSE 18420

CMD ["node", "server.js"]

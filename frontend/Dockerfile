FROM node:22-slim AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG VITE_CLERK_PUBLISHABLE_KEY
ENV VITE_CLERK_PUBLISHABLE_KEY=$VITE_CLERK_PUBLISHABLE_KEY
RUN npm run build

FROM node:22-slim

WORKDIR /app

COPY package.json server.js ./
COPY --from=build /app/dist ./dist

USER node

EXPOSE 18420

CMD ["node", "server.js"]

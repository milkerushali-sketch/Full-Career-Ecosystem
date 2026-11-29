FROM node:20
WORKDIR /app

COPY backend/api-server/package.json backend/api-server/pnpm-lock.yaml* ./
RUN npm install -g pnpm
RUN pnpm install

COPY backend/api-server ./

EXPOSE 8080
CMD ["pnpm", "run", "dev"]

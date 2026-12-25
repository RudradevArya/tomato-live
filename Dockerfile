FROM node:26-alpine
WORKDIR /app
RUN npm install --global pnpm@12

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile
COPY drizzle ./drizzle
COPY src ./src

USER node
EXPOSE 3000
CMD ["node", "src/main.ts"]

FROM node:20-alpine
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY src ./src
COPY skills ./skills
RUN npm ci && npm run build
ENTRYPOINT ["node", "dist/cli.js", "serve"]

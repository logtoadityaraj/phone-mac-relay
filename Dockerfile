# Minimal, free-tier-friendly image for Fly.io
FROM node:20-alpine

WORKDIR /app

# Install only production deps (just "ws")
COPY package.json package-lock.json* ./
RUN npm install --omit=dev

# App source
COPY server.js ./

# Fly sets PORT; default to 8080 locally
ENV PORT=8080
EXPOSE 8080

CMD ["node", "server.js"]

FROM node:20-alpine
WORKDIR /app
COPY server.js .
EXPOSE 8088
HEALTHCHECK --interval=5s --timeout=3s --retries=10 CMD wget -qO- http://localhost:8088/health || exit 1
CMD ["node", "server.js"]

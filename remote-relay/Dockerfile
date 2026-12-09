FROM node:20-alpine
WORKDIR /app
COPY server.mjs mcpGateway.mjs ./
COPY mobile ./mobile
ENV HOST=0.0.0.0
ENV PORT=18766
EXPOSE 18766
CMD ["node", "server.mjs"]

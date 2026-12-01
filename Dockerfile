FROM node:22-alpine
WORKDIR /app
COPY package.json server.mjs ./
COPY src ./src
COPY public ./public
COPY contracts ./contracts
EXPOSE 3088
ENV PORT=3088
ENV AEVUM_RPC_URL=https://rpc-test.qday.info
ENV AEVUM_CHAIN_ID=44005
ENV TUSD8_ADDRESS=0x456569838f1d43009A91ebA4263147Afd7233483
CMD ["node", "server.mjs"]

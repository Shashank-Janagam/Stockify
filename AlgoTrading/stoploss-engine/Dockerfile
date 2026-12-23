FROM node:22

WORKDIR /app

# Copy Kafka-communication
COPY Kafka-communication ./Kafka-communication
RUN cd Kafka-communication && npm install --omit=dev

# Copy AlgoTrading
COPY OrderExecution/services/priceHeap.mjs ./OrderExecution/services/priceHeap.mjs
COPY AlgoTrading ./AlgoTrading
WORKDIR /app/AlgoTrading
RUN npm install --production

CMD ["node", "stoploss-engine/stoploss.js"]

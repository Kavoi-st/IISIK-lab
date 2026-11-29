const { Kafka } = require('kafkajs');

const kafka = new Kafka({
  clientId: process.env.KAFKA_CLIENT_ID || 'appliance-repair-system',
  brokers: (process.env.KAFKA_BROKERS || 'localhost:9092').split(','),
  retry: { retries: Number(process.env.KAFKA_RETRIES || 5), initialRetryTime: 300 }
});

module.exports = {
  producer: kafka.producer(),
  consumer: (groupId) => kafka.consumer({ groupId })
};


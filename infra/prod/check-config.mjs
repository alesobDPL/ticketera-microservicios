// Recibe `docker compose config --format json` por la entrada estándar y rechaza una configuración de
// producción insegura. Nombra el servicio y la variable, nunca el valor.
const EDGE_NETWORK = 'ticketera-edge';
const MIN_SECRET_LENGTH = 32;
const PLACEHOLDER = /change-?me/i;
const SECRET_NAME = /(PASSWORD|PASS|SECRET)$/;
const URL_SAFE = /^[A-Za-z0-9]+$/;
// Si falta memoria o CPU, la demo cede ante los otros proyectos del servidor.
const PRIORITY = { oom_score_adj: 500, cpu_shares: 256 };
// El grupo de systemd que limita la CPU y el swap de toda la demo.
const CGROUP_PARENT = 'ticketera.slice';

const FIXED_VALUES = {
  gateway: {
    COOKIE_SECURE: 'true',
    TRUST_PROXY: 'true',
    FIXED_LOGIN_ENABLED: 'false',
    LOAD_USERS_COUNT: '0',
    RATE_LIMIT_WRITE_IP: '120/60',
    RATE_LIMIT_WRITE_GLOBAL: '600/60',
    RATE_LIMIT_GUEST_DAILY: '30/86400',
  },
  reservas: { SEATS_PER_IP_MAX: '36' },
  web: { FIXED_LOGIN_ENABLED: 'false' },
};

// Sin uno de estos la pila no es segura: se exigen aunque la variable desaparezca del archivo.
const REQUIRED_SECRETS = {
  postgres: [
    'POSTGRES_PASSWORD',
    'GATEWAY_DB_PASSWORD',
    'EVENTOS_DB_PASSWORD',
    'RESERVAS_DB_PASSWORD',
    'PAGOS_DB_PASSWORD',
    'ENTRADAS_DB_PASSWORD',
  ],
  rabbitmq: ['RABBITMQ_DEFAULT_PASS'],
  'rabbitmq-setup': [
    'RABBITMQ_PASSWORD',
    'GATEWAY_MQ_PASSWORD',
    'EVENTOS_MQ_PASSWORD',
    'RESERVAS_MQ_PASSWORD',
    'PAGOS_MQ_PASSWORD',
    'ENTRADAS_MQ_PASSWORD',
    'PASARELA_MQ_PASSWORD',
  ],
  gateway: ['JWT_SECRET'],
  'entradas-avisos': ['TICKET_HMAC_SECRET'],
};

async function readInput() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function checkNetworks(config, problems) {
  if (config.networks?.default?.internal !== true) {
    problems.push('La red default no es interna.');
  }
  const edge = config.networks?.edge;
  if (edge?.name !== EDGE_NETWORK || edge?.external !== true) {
    problems.push(`La red edge no es la red externa ${EDGE_NETWORK}.`);
  }
  for (const [name, service] of Object.entries(config.services)) {
    if (service.network_mode) problems.push(`${name}: usa network_mode.`);
    for (const network of Object.keys(service.networks ?? {})) {
      if (network === 'default' || (name === 'web' && network === 'edge')) continue;
      problems.push(`${name}: está en la red ${network}; solo web puede salir de la red interna.`);
    }
  }
  if (!config.services.web?.networks?.edge?.aliases?.includes('ticketera-web')) {
    problems.push('web: falta en la red edge con el alias ticketera-web.');
  }
}

// La única publicación admitida: `web` en 127.0.0.1, para un proxy que ya corre en el sistema.
function isLocalWebPort(name, port) {
  return name === 'web' && port.host_ip === '127.0.0.1' && port.target === 3000 &&
    port.protocol === 'tcp' && /^[1-9]\d*$/.test(port.published ?? '');
}

function checkServices(config, problems) {
  for (const [name, service] of Object.entries(config.services)) {
    const ports = service.ports ?? [];
    if (ports.length > 1 || !ports.every((port) => isLocalWebPort(name, port))) {
      problems.push(`${name}: publica puertos; solo se admite web en 127.0.0.1 hacia su puerto 3000.`);
    }
    for (const [key, expected] of Object.entries(PRIORITY)) {
      if (Number(service[key]) !== expected) problems.push(`${name}: ${key} debe ser ${expected}.`);
    }
    if (service.cgroup_parent !== CGROUP_PARENT) {
      problems.push(`${name}: cgroup_parent debe ser ${CGROUP_PARENT}.`);
    }
    const memory = Number(service.deploy?.resources?.limits?.memory ?? service.mem_limit);
    if (!(memory > 0)) problems.push(`${name}: no tiene límite de memoria.`);
  }
}

function checkFixedValues(config, problems) {
  for (const [name, values] of Object.entries(FIXED_VALUES)) {
    for (const [variable, expected] of Object.entries(values)) {
      if (config.services[name]?.environment?.[variable] !== expected) {
        problems.push(`${name}: ${variable} debe ser "${expected}".`);
      }
    }
  }
}

function checkSecrets(config, problems) {
  for (const [name, variables] of Object.entries(REQUIRED_SECRETS)) {
    for (const variable of variables) {
      if (!config.services[name]?.environment?.[variable]) {
        problems.push(`${name}: falta el secreto ${variable}.`);
      }
    }
  }
  for (const [name, service] of Object.entries(config.services)) {
    for (const [variable, raw] of Object.entries(service.environment ?? {})) {
      const value = String(raw ?? '');
      if (PLACEHOLDER.test(value)) {
        problems.push(`${name}: ${variable} tiene un valor de ejemplo.`);
      }
      // Vacía es válida para lo que producción apaga; lo obligatorio ya se exigió arriba.
      if (!value || !SECRET_NAME.test(variable)) continue;
      if (value.length < MIN_SECRET_LENGTH) {
        problems.push(`${name}: ${variable} tiene menos de ${MIN_SECRET_LENGTH} caracteres.`);
      }
      if (variable.endsWith('_MQ_PASSWORD') && !URL_SAFE.test(value)) {
        problems.push(`${name}: ${variable} solo admite letras y números.`);
      }
    }
  }
}

function findProblems(config) {
  const problems = [];
  for (const check of [checkServices, checkNetworks, checkFixedValues, checkSecrets]) {
    check(config, problems);
  }
  return problems;
}

let config;
try {
  config = JSON.parse(await readInput());
} catch {
  // El mensaje del error copiaría parte de la entrada, que lleva secretos.
  config = undefined;
}

if (!config?.services || Object.keys(config.services).length === 0) {
  console.error('check-config: la entrada no es la salida de `docker compose config --format json`.');
  process.exitCode = 1;
} else {
  const problems = findProblems(config);
  if (problems.length) {
    console.error(['check-config: configuración rechazada.', ...problems.map((p) => `- ${p}`)].join('\n'));
    process.exitCode = 1;
  } else {
    console.log('check-config: configuración de producción correcta.');
  }
}

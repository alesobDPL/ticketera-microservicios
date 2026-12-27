import {
  checkDatabaseInvariant,
  checkHoldOutput,
  runCheck,
  runK6,
  withLoadGateway,
} from './lib/load-stack.mjs';

const users = 100;
const script = 'hold.js';

try {
  withLoadGateway({
    users,
    measure: ({ password, sql }) => {
      const output = runCheck(3, 'Carga con k6', () => runK6({ script, mode: 'hold', users, password }));
      // Cada usuario de `hold.js` retiene dos asientos de la fila A, entre A1 y A10.
      runCheck(4, 'Exclusividad en los HTTP 201', () =>
        checkHoldOutput(output, { minSeats: 2, maxSeats: 2, seatPattern: /^A(?:[1-9]|10)$/ }));
      runCheck(5, 'Invariante SQL', () => checkDatabaseInvariant(sql));
    },
    release: ({ password }) =>
      runCheck(6, 'Liberación de retenciones', () => runK6({ script, mode: 'release', users, password })),
  });
  console.log('INVARIANTE OK');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

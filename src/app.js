import express from 'express';
import { fileURLToPath } from 'node:url';
import { createRepository } from './repository.js';
import { createAuth } from './auth.js';
import { createRentalService, withOverdue } from './rental-service.js';
import { createEquipmentService } from './equipment-service.js';
import { AppError, badInput, missing, forbidden } from './errors.js';
import { todayKST } from './dates.js';
import * as v from './validate.js';

/**
 * Express 앱을 만듭니다. 서버(server.js)와 테스트가 같은 함수를 사용합니다.
 * - clock: 현재 시각 함수. 테스트에서 날짜를 고정해 연체·기간 규칙을 검증합니다.
 * - wrapRepo: 테스트에서 저장소 함수를 바꿔 "처리 도중 오류"를 일부러 일으키는 데 씁니다.
 */
export function createApp({ db, secret, clock = () => new Date(), wrapRepo = repo => repo }) {
  const repo = wrapRepo(createRepository(db));
  const auth = createAuth({ repo, secret });
  const rentals = createRentalService({ repo, clock });
  const equipment = createEquipmentService({ repo });
  const today = () => todayKST(clock());
  const requireLogin = auth.middleware;

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  // ---------- 상태 확인·인증 ----------
  app.get('/api/health', (_req, res) => res.json({ status: 'ok', today: today() }));
  app.post('/api/auth/signup', (req, res) => res.status(201).json(auth.signup(v.signupBody(req.body))));
  app.post('/api/auth/login', (req, res) => {
    const { username, password } = v.loginBody(req.body);
    res.json(auth.login(username, password));
  });
  app.get('/api/me', requireLogin, (req, res) => res.json(req.user));

  // ---------- 장비 ----------
  app.get('/api/equipment', (_req, res) => res.json(repo.equipmentList()));
  app.get('/api/equipment/:id', (req, res) => {
    const item = repo.equipment(v.positiveId(req.params.id));
    if (!item) throw missing('장비');
    res.json(item);
  });
  app.get('/api/equipment/:id/schedule', (req, res) => {
    const id = v.positiveId(req.params.id);
    if (!repo.equipment(id)) throw missing('장비');
    res.json(repo.schedule(id, today()));
  });
  app.post('/api/equipment', requireLogin, (req, res) => {
    const created = equipment.create(req.user, v.equipmentBody(req.body));
    res.status(201).location(`/api/equipment/${created.id}`).json(created);
  });
  app.patch('/api/equipment/:id', requireLogin, (req, res) =>
    res.json(equipment.update(req.user, v.positiveId(req.params.id), v.equipmentBody(req.body, { partial: true }))));
  app.post('/api/equipment/:id/deactivate', requireLogin, (req, res) => {
    v.emptyBody(req.body);
    res.json(equipment.deactivate(req.user, v.positiveId(req.params.id)));
  });
  app.post('/api/equipment/:id/activate', requireLogin, (req, res) => {
    v.emptyBody(req.body);
    res.json(equipment.activate(req.user, v.positiveId(req.params.id)));
  });
  app.delete('/api/equipment/:id', requireLogin, (req, res) => {
    equipment.remove(req.user, v.positiveId(req.params.id));
    res.status(204).end();
  });

  // ---------- 대여 ----------
  // 조회 권한: 학생은 본인 신청만, 담당자는 전체
  const loadVisibleRental = (user, id) => {
    const rental = repo.rental(v.positiveId(id));
    if (!rental) throw missing('대여 신청');
    if (user.role !== 'MANAGER' && rental.userId !== user.id) throw forbidden('본인의 신청만 조회할 수 있습니다.');
    return rental;
  };

  app.post('/api/rentals', requireLogin, (req, res) => {
    const created = rentals.request(req.user, v.rentalBody(req.body));
    res.status(201).location(`/api/rentals/${created.id}`).json(created);
  });
  app.get('/api/rentals/mine', requireLogin, (req, res) =>
    res.json(repo.rentalsOfUser(req.user.id).map(r => withOverdue(r, today()))));
  app.get('/api/rentals', requireLogin, (req, res) => {
    if (req.user.role !== 'MANAGER') throw forbidden('장비 담당자만 전체 신청을 조회할 수 있습니다.');
    res.json(repo.rentals(v.statusFilter(req.query.status)).map(r => withOverdue(r, today())));
  });
  app.get('/api/rentals/:id', requireLogin, (req, res) => res.json(withOverdue(loadVisibleRental(req.user, req.params.id), today())));
  app.get('/api/rentals/:id/history', requireLogin, (req, res) => res.json(repo.history(loadVisibleRental(req.user, req.params.id).id)));

  const actions = { approve: 'approve', cancel: 'cancel', checkout: 'checkout', return: 'returnRental' };
  for (const [path, method] of Object.entries(actions)) {
    app.post(`/api/rentals/:id/${path}`, requireLogin, (req, res) => {
      const id = v.positiveId(req.params.id);
      v.emptyBody(req.body);
      res.json(rentals[method](req.user, id));
    });
  }
  app.post('/api/rentals/:id/reject', requireLogin, (req, res) =>
    res.json(rentals.reject(req.user, v.positiveId(req.params.id), v.reasonBody(req.body))));

  // ---------- 정적 화면과 오류 처리 ----------
  app.use('/api', (_req, _res, next) => next(missing('API')));
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));

  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') err = badInput();
    const known = err instanceof AppError;
    if (!known) console.error(`[오류] ${new Date().toISOString()} ${err.message}`);
    const status = known ? err.status : 500;
    if (status === 401) res.set('WWW-Authenticate', 'Bearer');
    res.status(status).json(known
      ? { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) }
      : { code: 'INTERNAL_ERROR', message: '서버에서 요청을 처리하지 못했습니다. 변경 사항은 저장되지 않았습니다.' });
  });

  return app;
}

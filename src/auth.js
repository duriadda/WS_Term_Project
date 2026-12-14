import jwt from 'jsonwebtoken';
import { AppError, conflict, isUniqueViolation } from './errors.js';
import { hashPassword, verifyPassword, burnPasswordCheck } from './password.js';

// 과제 2의 JWT 인증을 가져와 회원가입을 추가했습니다.
const ISSUER = 'equipment-rental';
const AUDIENCE = 'equipment-rental-web';
const TOKEN_TTL = '2h';

export const publicUser = u => ({ id: u.id, username: u.username, name: u.name, role: u.role });

export function createAuth({ repo, secret }) {
  return {
    // 회원가입은 학생 계정만 만듭니다. 역할은 서버가 정하며 요청 본문으로 받지 않습니다.
    signup({ username, password, name }) {
      if (repo.userByUsername(username)) throw conflict('USERNAME_TAKEN', '이미 사용 중인 아이디입니다.');
      const { salt, hash } = hashPassword(password);
      try {
        return publicUser(repo.insertUser({ username, name, role: 'STUDENT', salt, hash }));
      } catch (e) {
        if (isUniqueViolation(e)) throw conflict('USERNAME_TAKEN', '이미 사용 중인 아이디입니다.');
        throw e;
      }
    },

    login(username, password) {
      const user = repo.userByUsername(username);
      const ok = user ? verifyPassword(password, user.salt, user.password_hash) : burnPasswordCheck(password);
      if (!ok) throw new AppError(401, 'INVALID_CREDENTIALS', '아이디 또는 비밀번호가 올바르지 않습니다.');
      const accessToken = jwt.sign({}, secret, { algorithm: 'HS256', subject: String(user.id), issuer: ISSUER, audience: AUDIENCE, expiresIn: TOKEN_TTL });
      return { accessToken, user: publicUser(user) };
    },

    // 인증 미들웨어: 토큰 서명·만료를 확인하고, 사용자와 역할은 매 요청마다 DB에서 다시 읽습니다.
    middleware(req, _res, next) {
      const header = req.get('Authorization') || '';
      if (!header.startsWith('Bearer ')) return next(new AppError(401, 'TOKEN_REQUIRED', '로그인이 필요합니다.'));
      try {
        const payload = jwt.verify(header.slice(7), secret, { algorithms: ['HS256'], issuer: ISSUER, audience: AUDIENCE });
        if (typeof payload !== 'object' || !/^\d+$/.test(payload.sub ?? '')) throw new Error('bad subject');
        const user = repo.userById(Number(payload.sub));
        if (!user) throw new Error('unknown user');
        req.user = publicUser(user);
        next();
      } catch (e) {
        const expired = e.name === 'TokenExpiredError';
        next(new AppError(401, expired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN',
          expired ? '로그인이 만료되었습니다. 다시 로그인하세요.' : '인증 정보가 유효하지 않습니다. 다시 로그인하세요.'));
      }
    }
  };
}

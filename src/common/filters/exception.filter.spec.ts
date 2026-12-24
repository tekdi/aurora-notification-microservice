import { BadRequestException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { AllExceptionsFilter } from './exception.filter';

// Unsigned test token with only a "sub" claim (the filter only decodes it for logging).
const token = (sub: string) =>
  ['e30', Buffer.from(JSON.stringify({ sub })).toString('base64url'), 'sig'].join('.');

const run = (exception: any, headers: Record<string, string> = {}) => {
  const res: any = { status: jest.fn(() => res), json: jest.fn(() => res) };
  const host: any = {
    switchToHttp: () => ({
      getResponse: () => res,
      getRequest: () => ({ headers, url: '/notification/send', method: 'POST' }),
    }),
  };
  new AllExceptionsFilter('api.send.notification').catch(exception, host);
  return res;
};

describe('AllExceptionsFilter', () => {
  beforeAll(() => jest.spyOn(console, 'error').mockImplementation(() => undefined));

  it('returns the real error for a call without a token (service-to-service)', () => {
    expect(run(new NotFoundException('Template not found')).status).toHaveBeenCalledWith(404);
    expect(run(new BadRequestException('bad body')).status).toHaveBeenCalledWith(400);
    expect(run(new Error('provider down')).status).toHaveBeenCalledWith(500);
  });

  it('returns the real error when the token cannot be read', () => {
    expect(run(new NotFoundException('x'), { authorization: 'Bearer not-a-jwt' }).status).toHaveBeenCalledWith(404);
  });

  it('returns the real error with a valid token', () => {
    expect(run(new BadRequestException('x'), { authorization: `Bearer ${token('u1')}` }).status).toHaveBeenCalledWith(400);
  });

  it('still returns 401 when the error itself is Unauthorized', () => {
    expect(run(new UnauthorizedException()).status).toHaveBeenCalledWith(401);
  });
});

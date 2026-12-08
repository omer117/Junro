import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../../db/client.js';
import { trips } from '../../db/schema.js';
import { resetDb, testDatabaseUrl } from '../../db/test-db.js';
import { createTestApp, signInAs } from '../../test-app.js';

const { db, pool } = createDb(testDatabaseUrl);
const app = createTestApp(db);

beforeEach(() => resetDb(db));
afterAll(() => pool.end());

/** A trip from 1 to 10 April 2027. */
const tripBody = { name: 'Japan', startDate: '2027-04-01', endDate: '2027-04-10' };

const dayBody = (date: string) => ({
  date,
  start: { lat: 10, lng: 0 },
  end: { lat: 10, lng: 0 },
  startTime: 540,
  travelMode: 'walking',
});

const stayBody = (firstDate: string, dayCount: number) => ({
  name: 'Tokyo',
  firstDate,
  dayCount,
  hotel: { lat: 10, lng: 0 },
  travelMode: 'walking',
  startTime: 540,
});

async function setup() {
  const { agent } = await signInAs(db, app);
  const { body: trip } = await agent.post('/trips').send(tripBody).expect(201);
  return { agent, trip };
}

describe('the dates of a trip', () => {
  it('are given when the trip is created, and sent back', async () => {
    const { trip } = await setup();

    expect(trip).toMatchObject({ startDate: '2027-04-01', endDate: '2027-04-10' });
  });

  it.each([
    { name: 'Japan' },
    { name: 'Japan', startDate: '2027-04-01' },
    { name: 'Japan', startDate: '2027-04-10', endDate: '2027-04-01' },
    { name: 'Japan', startDate: '2027-04-01', endDate: 'soon' },
  ])('refuses a new trip without a valid range %j', async (body) => {
    const { agent } = await signInAs(db, app);

    const res = await agent.post('/trips').send(body);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
  });

  it('refuses a trip longer than a year', async () => {
    const { agent } = await signInAs(db, app);

    const res = await agent
      .post('/trips')
      .send({ name: 'Long', startDate: '2027-01-01', endDate: '2028-01-02' });

    expect(res.status).toBe(400);
  });

  it('accepts a day inside the trip, on its first and last date too', async () => {
    const { agent, trip } = await setup();

    await agent.post(`/trips/${trip.id}/days`).send(dayBody('2027-04-01')).expect(201);
    await agent.post(`/trips/${trip.id}/days`).send(dayBody('2027-04-10')).expect(201);
  });

  it.each(['2027-03-31', '2027-04-11', '2026-04-05'])(
    'refuses a day on %s, outside the trip',
    async (date) => {
      const { agent, trip } = await setup();

      const res = await agent.post(`/trips/${trip.id}/days`).send(dayBody(date));

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('validation_error');
      expect(res.body.error.details[0].path).toBe('date');
    },
  );

  it('refuses moving a day outside the trip', async () => {
    const { agent, trip } = await setup();
    const { body: day } = await agent.post(`/trips/${trip.id}/days`).send(dayBody('2027-04-02'));

    const res = await agent.patch(`/days/${day.id}`).send({ date: '2027-05-02' });

    expect(res.status).toBe(400);
    expect(res.body.error.details[0].path).toBe('date');
  });

  it('refuses a stay that runs past the end of the trip', async () => {
    const { agent, trip } = await setup();

    const res = await agent.post(`/trips/${trip.id}/segments`).send(stayBody('2027-04-08', 4));

    expect(res.status).toBe(400);
    expect(res.body.error.details[0].path).toBe('firstDate');
  });

  it('refuses shrinking the trip so that a day falls outside it', async () => {
    const { agent, trip } = await setup();
    await agent.post(`/trips/${trip.id}/days`).send(dayBody('2027-04-09')).expect(201);

    const res = await agent.patch(`/trips/${trip.id}`).send({ endDate: '2027-04-05' });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('days_outside_trip');
  });

  it('lets the trip grow or shrink around its days', async () => {
    const { agent, trip } = await setup();
    await agent.post(`/trips/${trip.id}/days`).send(dayBody('2027-04-03')).expect(201);

    const res = await agent
      .patch(`/trips/${trip.id}`)
      .send({ startDate: '2027-04-03', endDate: '2027-04-20' })
      .expect(200);

    expect(res.body).toMatchObject({ startDate: '2027-04-03', endDate: '2027-04-20' });
  });

  it('refuses a change that would end the trip before it starts', async () => {
    const { agent, trip } = await setup();

    const res = await agent.patch(`/trips/${trip.id}`).send({ startDate: '2027-04-20' });

    expect(res.status).toBe(400);
  });

  it('does not limit the days of an older trip that has no dates', async () => {
    const { agent, trip } = await setup();
    await db.update(trips).set({ startDate: null, endDate: null });

    await agent.post(`/trips/${trip.id}/days`).send(dayBody('2030-01-01')).expect(201);
  });
});

describe('days and stays share no date', () => {
  it('refuses a day of its own on a date a stay already has', async () => {
    const { agent, trip } = await setup();
    await agent.post(`/trips/${trip.id}/segments`).send(stayBody('2027-04-02', 3)).expect(201);

    const res = await agent.post(`/trips/${trip.id}/days`).send(dayBody('2027-04-03'));

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('date_in_stay');
  });

  it('refuses a stay over the date of a day of its own', async () => {
    const { agent, trip } = await setup();
    await agent.post(`/trips/${trip.id}/days`).send(dayBody('2027-04-03')).expect(201);

    const res = await agent.post(`/trips/${trip.id}/segments`).send(stayBody('2027-04-02', 3));

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('segment_overlap');
  });

  it("does not move a stay's day to another date (the stay keeps its dates)", async () => {
    const { agent, trip } = await setup();
    const { body: stay } = await agent
      .post(`/trips/${trip.id}/segments`)
      .send(stayBody('2027-04-02', 2));
    const { body: detail } = await agent.get(`/segments/${stay.id}`);

    const res = await agent.patch(`/days/${detail.days[0].id}`).send({ date: '2027-04-07' });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('date_in_stay');
  });
});

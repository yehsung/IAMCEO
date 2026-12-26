// 0.4.0 예약의 시각 셈: 되풀이, 서머타임, 월말, 자정, 시간대, 시계가 뒤로 갔을 때, 확인 문장.
import { afterEach, describe, expect, test } from "bun:test";
import { describeWhen, isDate, isTime, isTimeZone, localAt, nextAfter, resolveDay, tooFar, zonedToUtc, type ScheduleRule } from "../server/schedule-time.ts";

const SEOUL = "Asia/Seoul", NEW_YORK = "America/New_York", LONDON = "Europe/London";
const at = (iso: string) => Date.parse(iso);
const iso = (ms: number | null) => ms === null ? null : new Date(ms).toISOString().replace(":00.000Z", "Z");
const rule = (part: Partial<ScheduleRule> & Pick<ScheduleRule, "repeat">): ScheduleRule => ({ time: "09:00", timeZone: SEOUL, ...part });
/** 앞 실행의 시각을 넣어 이어서 n 번. */
const run = (r: ScheduleRule, after: string, n: number) => {
  const out: (string | null)[] = [];
  let from = at(after);
  for (let i = 0; i < n; i++) { const next = nextAfter(r, from); out.push(iso(next)); if (next === null) break; from = next; }
  return out;
};
// 2026-12-24(목) 14:10 서울
const NOW = "2026-12-24T05:10:00Z";

describe("되풀이", () => {
  test("한 번: 남았으면 그 시각, 지났으면 없음. 바로 그 순간도 지난 것이다", () => {
    const once = rule({ repeat: "once", date: "2026-12-25" });
    expect(run(once, NOW, 2)).toEqual(["2026-12-25T00:00Z", null]);
    expect(nextAfter(once, at("2026-12-25T00:00:00Z"))).toBeNull();
    expect(nextAfter(once, at("2026-12-25T00:00:00Z") - 1)).toBe(at("2026-12-25T00:00:00Z"));
  });

  test("매일·평일·매주", () => {
    expect(run(rule({ repeat: "daily" }), NOW, 3)).toEqual(["2026-12-25T00:00Z", "2026-12-26T00:00Z", "2026-12-27T00:00Z"]);
    expect(run(rule({ repeat: "daily", time: "18:30" }), NOW, 2)).toEqual(["2026-12-24T09:30Z", "2026-12-25T09:30Z"]);
    expect(run(rule({ repeat: "weekdays" }), NOW, 3)).toEqual(["2026-12-25T00:00Z", "2026-12-28T00:00Z", "2026-12-29T00:00Z"]);
    expect(run(rule({ repeat: "weekly", weekdays: [1, 4] }), NOW, 3)).toEqual(["2026-12-28T00:00Z", "2026-12-31T00:00Z", "2027-01-04T00:00Z"]);
    expect(run(rule({ repeat: "weekly", weekdays: [7] }), NOW, 2)).toEqual(["2026-12-27T00:00Z", "2027-01-03T00:00Z"]);
  });

  test("매월 31일은 그 달의 마지막 날이다. 2월은 윤년도 본다", () => {
    const last = rule({ repeat: "monthly", monthDay: 31, timeZone: "UTC" });
    expect(run(last, "2027-01-15T00:00:00Z", 5)).toEqual(["2027-01-31T09:00Z", "2027-02-28T09:00Z", "2027-03-31T09:00Z", "2027-04-30T09:00Z", "2027-05-31T09:00Z"]);
    expect(run(last, "2028-02-01T00:00:00Z", 1)).toEqual(["2028-02-29T09:00Z"]);
    expect(run(rule({ repeat: "monthly", monthDay: 30, timeZone: "UTC" }), "2027-02-01T00:00:00Z", 2)).toEqual(["2027-02-28T09:00Z", "2027-03-30T09:00Z"]);
    // 마지막 날에 돈 바로 뒤에도 다음 달까지 간다.
    expect(run(rule({ repeat: "monthly", monthDay: 1, timeZone: "UTC" }), "2027-01-01T09:00:00Z", 2)).toEqual(["2027-02-01T09:00Z", "2027-03-01T09:00Z"]);
  });

  test("자정: 0시는 그 날짜의 시작이다. 날짜는 예약의 시간대로 본다", () => {
    // 서울은 25일 0시 10분이지만 UTC 로는 아직 24일이다.
    const after = "2026-12-24T15:10:00Z";
    expect(run(rule({ repeat: "daily", time: "00:00" }), after, 2)).toEqual(["2026-12-25T15:00Z", "2026-12-26T15:00Z"]);
    expect(run(rule({ repeat: "daily", time: "00:00" }), "2026-12-24T14:59:59Z", 1)).toEqual(["2026-12-24T15:00Z"]);
    expect(run(rule({ repeat: "daily", time: "23:59" }), after, 1)).toEqual(["2026-12-25T14:59Z"]);
    expect(run(rule({ repeat: "monthly", monthDay: 31, time: "00:00" }), "2026-12-30T14:59:00Z", 1)).toEqual(["2026-12-30T15:00Z"]);
    expect(run(rule({ repeat: "once", date: "2027-01-01", time: "00:00" }), NOW, 1)).toEqual(["2026-12-31T15:00Z"]);
    expect(localAt(at("2026-12-31T15:00:00Z"), SEOUL)).toEqual({ date: "2027-01-01", time: "00:00" });
  });
});

describe("서머타임", () => {
  test("시작: 없어진 시각은 건너뛴 만큼 뒤로 민다. 그날 한 번만 돌고 다음 날은 제 시각이다", () => {
    // 뉴욕 2027-03-14 02:00 → 03:00
    expect(iso(zonedToUtc("2027-03-14", "02:30", NEW_YORK))).toBe("2027-03-14T07:30Z");
    expect(localAt(at("2027-03-14T07:30:00Z"), NEW_YORK).time).toBe("03:30");
    expect(run(rule({ repeat: "daily", time: "02:30", timeZone: NEW_YORK }), "2027-03-13T00:00:00Z", 3)).toEqual(["2027-03-13T07:30Z", "2027-03-14T07:30Z", "2027-03-15T06:30Z"]);
    // 런던 2027-03-28 01:00 → 02:00
    expect(run(rule({ repeat: "daily", time: "01:30", timeZone: LONDON }), "2027-03-27T00:00:00Z", 3)).toEqual(["2027-03-27T01:30Z", "2027-03-28T01:30Z", "2027-03-29T00:30Z"]);
    expect(localAt(at("2027-03-28T01:30:00Z"), LONDON).time).toBe("02:30");
  });

  test("끝: 두 번 있는 시각은 앞의 것 한 번만 돈다", () => {
    // 뉴욕 2026-11-01 02:00 → 01:00. 01:30 은 05:30Z 와 06:30Z 두 번이다.
    const daily = rule({ repeat: "daily", time: "01:30", timeZone: NEW_YORK });
    expect(run(daily, "2026-10-31T00:00:00Z", 3)).toEqual(["2026-10-31T05:30Z", "2026-11-01T05:30Z", "2026-11-02T06:30Z"]);
    // 두 번째 01:30 의 앞뒤에서 물어도 그날 것은 다시 나오지 않는다.
    for (const after of ["2026-11-01T05:45:00Z", "2026-11-01T06:29:59Z", "2026-11-01T06:30:00Z", "2026-11-01T06:31:00Z"]) expect(run(daily, after, 1)).toEqual(["2026-11-02T06:30Z"]);
    // 런던 2026-10-25 02:00 → 01:00
    expect(run(rule({ repeat: "daily", time: "01:30", timeZone: LONDON }), "2026-10-24T01:00:00Z", 2)).toEqual(["2026-10-25T00:30Z", "2026-10-26T01:30Z"]);
  });

  test("바뀌는 날에도 아침 9시는 벽시계 9시다. 서머타임이 없는 서울은 늘 같다", () => {
    expect(run(rule({ repeat: "daily", timeZone: NEW_YORK }), "2027-03-13T00:00:00Z", 3)).toEqual(["2027-03-13T14:00Z", "2027-03-14T13:00Z", "2027-03-15T13:00Z"]);
    expect(run(rule({ repeat: "daily", timeZone: LONDON }), "2026-10-24T00:00:00Z", 2)).toEqual(["2026-10-24T08:00Z", "2026-10-25T09:00Z"]);
    expect(run(rule({ repeat: "daily" }), "2027-03-13T00:00:00Z", 2)).toEqual(["2027-03-14T00:00Z", "2027-03-15T00:00Z"]);
  });

  test("자정이 없어지는 날에는 1시, 하루가 통째로 없는 날은 다음 날이다", () => {
    // 카이로 2027-04-30 00:00 → 01:00
    expect(run(rule({ repeat: "daily", time: "00:00", timeZone: "Africa/Cairo" }), "2027-04-29T00:00:00Z", 2)).toEqual(["2027-04-29T22:00Z", "2027-04-30T21:00Z"]);
    expect(localAt(at("2027-04-29T22:00:00Z"), "Africa/Cairo")).toEqual({ date: "2027-04-30", time: "01:00" });
    // 사모아에는 2011-12-30 이 없었다.
    const days = run(rule({ repeat: "daily", time: "12:00", timeZone: "Pacific/Apia" }), "2011-12-29T00:00:00Z", 3);
    expect(days).toEqual(["2011-12-29T22:00Z", "2011-12-30T22:00Z", "2011-12-31T22:00Z"]);
  });
});

describe("시계와 시간대", () => {
  const before = process.env.TZ;
  afterEach(() => { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; });

  test("이 Mac 의 시간대가 바뀌어도 예약은 만든 시간대를 지킨다", () => {
    const daily = rule({ repeat: "daily" }), monthly = rule({ repeat: "monthly", monthDay: 31, timeZone: NEW_YORK });
    const all = () => [run(daily, NOW, 3), run(monthly, NOW, 3), resolveDay("today", at("2026-12-24T15:10:00Z"), SEOUL, "09:00"), describeWhen(daily, nextAfter(daily, at(NOW))!, at(NOW), "ko", { title: "재고 정리" })];
    process.env.TZ = SEOUL;
    const home = all();
    for (const zone of [NEW_YORK, "Pacific/Kiritimati", "UTC"]) { process.env.TZ = zone; expect(all()).toEqual(home); }
  });

  test("시계가 뒤로 가면 셈은 그때의 다음 시각을 준다. 마지막 실행 뒤로 물으면 같은 시각이 다시 나오지 않는다", () => {
    const daily = rule({ repeat: "daily" }), due = at("2026-12-25T00:00:00Z"), clockBack = due - 30 * 60_000;
    expect(nextAfter(daily, clockBack)).toBe(due);
    expect(nextAfter(daily, Math.max(clockBack, due))).toBe(at("2026-12-26T00:00:00Z"));
  });

  test("모든 되풀이에서 다음 시각은 늘 뒤에 있고 벽시계가 맞다(두 해, 세 시간대)", () => {
    for (const timeZone of [SEOUL, NEW_YORK, LONDON]) for (const r of [rule({ repeat: "daily", time: "02:30", timeZone }), rule({ repeat: "weekdays", time: "01:30", timeZone }), rule({ repeat: "weekly", weekdays: [7], time: "02:00", timeZone }), rule({ repeat: "monthly", monthDay: 31, time: "00:00", timeZone })]) {
      let from = at("2026-01-01T00:00:00Z"), moved = 0;
      while (from < at("2028-01-01T00:00:00Z")) {
        const next = nextAfter(r, from)!;
        expect(next).toBeGreaterThan(from);
        if (localAt(next, timeZone).time !== r.time) moved++;
        from = next;
      }
      expect(moved).toBeLessThanOrEqual(2);
    }
  });
});

describe("날짜를 부르는 말", () => {
  const day = (name: string, time = "09:00", now = NOW, zone = SEOUL) => resolveDay(name, at(now), zone, time);
  test("오늘·내일·날짜", () => {
    expect([day("today"), day("tomorrow"), day("2027-02-28")]).toEqual(["2026-12-24", "2026-12-25", "2027-02-28"]);
    // 서울은 이미 25일이다.
    expect(day("tomorrow", "09:00", "2026-12-24T15:10:00Z")).toBe("2026-12-26");
    expect(day("today", "09:00", "2026-12-24T15:10:00Z", NEW_YORK)).toBe("2026-12-24");
    for (const bad of ["2027-02-29", "2027-13-01", "27-01-01", "월요일", "next-", "", "nextmon", "MON"]) expect({ bad, date: day(bad) }).toEqual({ bad, date: null });
  });

  test("요일은 아직 지나지 않은 가장 가까운 날이다. 오늘이 그 요일이면 시각이 남았을 때만 오늘이다", () => {
    expect([day("fri"), day("mon"), day("wed")]).toEqual(["2026-12-25", "2026-12-28", "2026-12-30"]);
    expect([day("thu", "18:00"), day("thu", "09:00"), day("thu", "14:10")]).toEqual(["2026-12-24", "2026-12-31", "2026-12-31"]);
  });

  test("next- 는 월요일에 시작하는 다음 주다", () => {
    expect([day("next-mon"), day("next-thu"), day("next-sun")]).toEqual(["2026-12-28", "2026-12-31", "2027-01-03"]);
    // 월요일과 일요일에 물어도 다음 주다.
    expect(day("next-mon", "09:00", "2026-12-28T03:00:00Z")).toBe("2027-01-04");
    expect(day("next-mon", "09:00", "2026-12-27T03:00:00Z")).toBe("2026-12-28");
  });

  test("글의 모양과 1년", () => {
    expect([isDate("2028-02-29"), isDate("2027-02-29"), isDate("2027-2-9")]).toEqual([true, false, false]);
    expect([isTime("00:00"), isTime("23:59"), isTime("24:00"), isTime("9:00"), isTime("09:60")]).toEqual([true, true, false, false, false]);
    expect([isTimeZone(SEOUL), isTimeZone("Mars/Base"), isTimeZone("")]).toEqual([true, false, false]);
    expect([tooFar("2027-12-24", at(NOW), SEOUL), tooFar("2027-12-25", at(NOW), SEOUL)]).toEqual([false, true]);
    expect([tooFar("2029-02-28", at("2028-02-29T03:00:00Z"), SEOUL), tooFar("2029-03-01", at("2028-02-29T03:00:00Z"), SEOUL)]).toEqual([false, true]);
  });
});

describe("확인 문장", () => {
  const say = (part: Partial<ScheduleRule> & Pick<ScheduleRule, "repeat">, now = NOW) => {
    const r = rule(part), next = nextAfter(r, at(now))!;
    return [describeWhen(r, next, at(now), "ko", { title: "재고 정리" }), describeWhen(r, next, at(now), "en", { title: "Stock check" })];
  };
  test("한 번", () => {
    expect(say({ repeat: "once", date: "2026-12-25" })).toEqual(["재고 정리는 내일(금) 오전 9시에 할게요", "I'll do \"Stock check\" tomorrow (Fri) at 9:00 AM"]);
    expect(say({ repeat: "once", date: "2026-12-28" })).toEqual(["재고 정리는 12월 28일(월) 오전 9시에 할게요", "I'll do \"Stock check\" on Mon, Dec 28 at 9:00 AM"]);
    expect(say({ repeat: "once", date: "2027-01-04" })).toEqual(["재고 정리는 2027년 1월 4일(월) 오전 9시에 할게요", "I'll do \"Stock check\" on Mon, Jan 4, 2027 at 9:00 AM"]);
    expect(say({ repeat: "once", date: "2026-12-24", time: "15:00" })).toEqual(["재고 정리는 오늘 오후 3시에 할게요", "I'll do \"Stock check\" today at 3:00 PM"]);
    expect(say({ repeat: "once", date: "2026-12-25", time: "09:30" })[0]).toBe("재고 정리는 내일(금) 오전 9시 30분에 할게요");
    expect(say({ repeat: "once", date: "2026-12-25", time: "12:00" })).toEqual(["재고 정리는 내일(금) 낮 12시에 할게요", "I'll do \"Stock check\" tomorrow (Fri) at 12:00 PM"]);
    expect(say({ repeat: "once", date: "2026-12-25", time: "00:00" })).toEqual(["재고 정리는 내일(금) 0시에 할게요", "I'll do \"Stock check\" tomorrow (Fri) at 12:00 AM"]);
    // 없어진 시각이면 실제로 도는 시각을 말한다.
    expect(say({ repeat: "once", date: "2027-03-14", time: "02:30", timeZone: NEW_YORK }, "2027-03-13T12:00:00Z")[0]).toBe("재고 정리는 내일(일) 오전 3시 30분에 할게요");
  });

  test("되풀이", () => {
    expect(say({ repeat: "daily" })).toEqual(["재고 정리는 내일(금)부터 매일 오전 9시에 할게요", "I'll do \"Stock check\" every day at 9:00 AM, starting tomorrow (Fri)"]);
    expect(say({ repeat: "daily", time: "18:00" })).toEqual(["재고 정리는 오늘부터 매일 오후 6시에 할게요", "I'll do \"Stock check\" every day at 6:00 PM, starting today"]);
    expect(say({ repeat: "weekdays" })).toEqual(["재고 정리는 내일(금)부터 평일마다 오전 9시에 할게요", "I'll do \"Stock check\" every weekday at 9:00 AM, starting tomorrow (Fri)"]);
    expect(say({ repeat: "weekly", weekdays: [1] })).toEqual(["재고 정리는 12월 28일(월)부터 매주 월요일 오전 9시에 할게요", "I'll do \"Stock check\" every Monday at 9:00 AM, starting Mon, Dec 28"]);
    expect(say({ repeat: "weekly", weekdays: [1, 4] })).toEqual(["재고 정리는 12월 28일(월)부터 매주 월·목요일 오전 9시에 할게요", "I'll do \"Stock check\" every Monday and Thursday at 9:00 AM, starting Mon, Dec 28"]);
    expect(say({ repeat: "weekly", weekdays: [1, 3, 5] })[1]).toBe("I'll do \"Stock check\" every Monday, Wednesday, and Friday at 9:00 AM, starting tomorrow (Fri)");
    expect(say({ repeat: "monthly", monthDay: 31 })).toEqual([expect.stringMatching(/^재고 정리는 .+부터 매월 말일 오전 9시에 할게요$/), "I'll do \"Stock check\" on the last day of each month at 9:00 AM, starting Thu, Dec 31"]);
    expect(say({ repeat: "monthly", monthDay: 5 })).toEqual(["재고 정리는 2027년 1월 5일(화)부터 매월 5일 오전 9시에 할게요", "I'll do \"Stock check\" on the 5th of each month at 9:00 AM, starting Tue, Jan 5, 2027"]);
    expect([1, 2, 3, 11, 12, 13, 21, 22, 23].map(monthDay => /the (\S+) of/.exec(say({ repeat: "monthly", monthDay })[1]!)![1])).toEqual(["1st", "2nd", "3rd", "11th", "12th", "13th", "21st", "22nd", "23rd"]);
  });
});

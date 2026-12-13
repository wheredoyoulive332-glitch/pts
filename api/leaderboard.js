const FIND_MATCH_URL = "https://congdong.ff.garena.vn/league-score-api/player/find-match";
const MATCH_URL = "https://congdong.ff.garena.vn/league-score-api/match";

async function postGarena(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Accept": "application/json" },
    body: JSON.stringify(body)
  });

  const raw = await response.text();
  let data;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error("Garena trả dữ liệu không phải JSON (HTTP " + response.status + ").");
  }

  if (!response.ok) {
    if (response.status === 401) throw new Error("Garena trả 401: API yêu cầu xác thực. Function hiện không sử dụng cookie cá nhân.");
    if (response.status === 403) throw new Error("Garena trả 403: API không cấp quyền cho máy chủ.");
    if (response.status === 429) throw new Error("Garena giới hạn số lượt truy cập (429). Hãy thử lại sau.");
    throw new Error(data.message || ("Garena API lỗi HTTP " + response.status + "."));
  }
  return data;
}

function cleanList(value) {
  return Array.isArray(value) ? value.filter(Boolean).map(v => String(v).trim()).filter(Boolean) : [];
}

function countOverlap(a, b) {
  const set = new Set(a);
  return b.filter(value => set.has(value)).length;
}

function numberOrZero(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

// Một team được nối giữa các trận khi có ít nhất 2 ID thành viên trùng nhau.
// Nếu Garena không trả ID, chỉ dùng tên team hoặc ít nhất 2 tên thành viên trùng nhau.
function aggregateTeams(rows) {
  const teams = [];

  for (const row of rows) {
    const ids = cleanList(row.playerAccountIds);
    const members = cleanList(row.accountNames);
    const teamName = String(row.teamName || "").trim();

    let team = teams.find(candidate => {
      if (candidate.matchIds.has(row.matchId)) return false;
      if (teamName && candidate.teamNames.has(teamName)) return true;
      if (ids.length && countOverlap(candidate.ids, ids) >= 2) return true;
      return members.length && countOverlap(candidate.members, members) >= 2;
    });

    if (!team) {
      team = {
        ids: new Set(),
        members: new Set(),
        teamNames: new Set(),
        matchIds: new Set(),
        booyah: 0,
        elims: 0,
        pts: 0
      };
      teams.push(team);
    }

    if (team.matchIds.has(row.matchId)) continue;

    ids.forEach(value => team.ids.add(value));
    members.forEach(value => team.members.add(value));
    if (teamName) team.teamNames.add(teamName);

    team.matchIds.add(row.matchId);
    team.booyah += numberOrZero(row.booyah);
    team.elims += numberOrZero(row.kill);
    // Dùng đúng điểm score do API trận đấu trả về, không tự suy diễn công thức.
    team.pts += numberOrZero(row.score);
  }

  return teams.map(team => {
    const members = Array.from(team.members);
    const names = Array.from(team.teamNames);
    return {
      teamName: names[0] || members.slice(0, 4).join(" / ") || "TEAM CHƯA ĐẶT TÊN",
      members,
      booyah: team.booyah,
      elims: team.elims,
      games: team.matchIds.size,
      pts: team.pts
    };
  }).sort((a, b) =>
    b.pts - a.pts || b.booyah - a.booyah || b.elims - a.elims
  );
}

async function mapWithLimit(items, limit, worker) {
  const output = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (true) {
      const index = nextIndex++;
      if (index >= items.length) return;
      output[index] = await worker(items[index], index);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => runWorker())
  );
  return output;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    return res.status(200).json({
      ok: true,
      service: "VLVT STUDIO leaderboard API",
      message: "Backend đang chạy. Gửi POST gồm accountId, startTime, endTime để tra cứu."
    });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Chỉ hỗ trợ GET và POST." });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const accountId = String(body.accountId || "").trim();
    const startTime = Number(body.startTime);
    const endTime = Number(body.endTime);

    if (!/^\d{5,20}$/.test(accountId)) {
      return res.status(400).json({ error: "UID không hợp lệ. Hãy nhập UID dạng số." });
    }
    if (!Number.isInteger(startTime) || !Number.isInteger(endTime) || endTime <= startTime) {
      return res.status(400).json({ error: "Thời gian không hợp lệ. Hãy kiểm tra ngày bắt đầu và kết thúc." });
    }
    if (endTime - startTime > 7 * 86400) {
      return res.status(400).json({ error: "Mỗi lần chỉ tra cứu tối đa 7 ngày." });
    }

    const found = await postGarena(FIND_MATCH_URL, {
      accountId,
      startTime,
      endTime
    });

    const matches = Array.isArray(found.matches) ? found.matches.slice(0, 60) : [];
    if (!matches.length) {
      return res.status(200).json({
        matchesFound: 0,
        processedMatches: 0,
        teams: [],
        message: "Không tìm thấy trận đấu trong khoảng thời gian đã chọn."
      });
    }

    // Giữ matchId bên ngoài payload chi tiết để không bị mất ID khi đọc match.ranks.
    const details = await mapWithLimit(matches, 4, async match => {
      const matchId = String(match.id || match.matchId || "");
      if (!matchId) return { matchId: "", detail: null, error: "Trận đấu thiếu ID." };

      try {
        const response = await postGarena(MATCH_URL, { matchId });
        return { matchId, detail: response.match || response, error: null };
      } catch (error) {
        return { matchId, detail: null, error: error.message };
      }
    });

    const rows = [];
    for (const result of details) {
      const ranks = result.detail && Array.isArray(result.detail.ranks)
        ? result.detail.ranks
        : [];
      for (const rank of ranks) {
        rows.push({ ...rank, matchId: result.matchId });
      }
    }

    const processedMatches = details.filter(result => result.detail).length;
    const warnings = details.filter(result => result.error).map(result => result.error);
    if (!processedMatches) {
      return res.status(502).json({
        error: warnings[0] || "Không lấy được dữ liệu chi tiết trận đấu.",
        matchesFound: matches.length,
        processedMatches: 0
      });
    }

    return res.status(200).json({
      matchesFound: matches.length,
      processedMatches,
      teams: aggregateTeams(rows),
      warnings: warnings.length ? warnings.slice(0, 3) : []
    });
  } catch (error) {
    return res.status(502).json({
      error: error.message || "Không thể lấy dữ liệu trận đấu từ Garena."
    });
  }
};

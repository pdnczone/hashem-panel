perf_get_enc() {
    if [[ -n "${PERF_ENC:-}" ]]; then
        [[ "$PERF_ENC" == "1" || "$PERF_ENC" == "true" ]] && echo 1 || echo 0
        return 0
    fi
    if [[ -f "$PERF_FILE" ]] && command -v python3 >/dev/null 2>&1; then
        python3 -c '
import json
try:
    with open("'"$PERF_FILE"'") as f:
        print(1 if json.load(f).get("proxy_encryption", False) else 0)
except Exception:
    print(0)
' 2>/dev/null && return 0
    elif [[ -f "$PERF_FILE" ]]; then
        grep -q '"proxy_encryption"[[:space:]]*:[[:space:]]*true' "$PERF_FILE" && echo 1 || echo 0
        return 0
    fi
    echo 0
}

perf_get_comp() {
    if [[ -n "${PERF_COMP:-}" ]]; then
        [[ "$PERF_COMP" == "1" || "$PERF_COMP" == "true" ]] && echo 1 || echo 0
        return 0
    fi
    if [[ -f "$PERF_FILE" ]] && command -v python3 >/dev/null 2>&1; then
        python3 -c '
import json
try:
    with open("'"$PERF_FILE"'") as f:
        print(1 if json.load(f).get("proxy_compression", False) else 0)
except Exception:
    print(0)
' 2>/dev/null && return 0
    elif [[ -f "$PERF_FILE" ]]; then
        grep -q '"proxy_compression"[[:space:]]*:[[:space:]]*true' "$PERF_FILE" && echo 1 || echo 0
        return 0
    fi
    echo 0
}

perf_set_val() {
    local key="$1" val="$2" is_raw="${3:-0}"
    init_perf_json
    if command -v python3 >/dev/null 2>&1; then
        python3 - "$PERF_FILE" "$key" "$val" "$is_raw" <<'PY'
import json, os, sys
path, key, val_str = sys.argv[1], sys.argv[2], sys.argv[3]
raw = sys.argv[4] not in ("", "0", "false", "False")
try:
    with open(path, "r") as f:
        d = json.load(f)
except Exception:
    d = {}
if raw:
    if val_str in ("true", "True", "1"):
        d[key] = True
    elif val_str in ("false", "False", "0"):
        d[key] = False
    else:
        try:
            d[key] = int(val_str)
        except Exception:
            d[key] = val_str
else:
    d[key] = val_str
for k in ("force_tls", "chaff_profile", "dpi_enabled", "dpi_rate", "dpi_burst", "auto_tune", "tuning_profile"):
    d.pop(k, None)
tmp = path + ".tmp"
with open(tmp, "w") as f:
    json.dump(d, f, indent=2)
os.chmod(tmp, 0o600)
os.replace(tmp, path)
PY
        chmod 600 "$PERF_FILE" 2>/dev/null || true
    fi
}

# drop keys of removed features from an existing perf.json (idempotent)
perf_prune_legacy_keys() {
    [[ -f "$PERF_FILE" ]] && command -v python3 >/dev/null 2>&1 || return 0
    python3 -c '
import json
path = "'"$PERF_FILE"'"
try:
    with open(path) as f:
        d = json.load(f)
    n = len(d)
    for k in ("force_tls", "chaff_profile", "dpi_enabled", "dpi_rate", "dpi_burst", "auto_tune", "tuning_profile"):
        d.pop(k, None)
    if len(d) != n:
        with open(path, "w") as f:
            json.dump(d, f, indent=2)
except Exception:
    pass
' 2>/dev/null || true
}

# ---- Auto Pool: one place decides poolCount (frpc) / maxPoolCount (frps) ----
# auto_pool in perf.json (missing = on). On: poolCount follows $AUTO_POOL_STATE written by autopool_tick;
# off: frp_pool_count / frp_max_pool from perf.json apply as typed.
perf_get_auto_pool() {
    if [[ -n "${PERF_AUTO_POOL:-}" ]]; then
        [[ "$PERF_AUTO_POOL" == "0" || "$PERF_AUTO_POOL" == "false" ]] && echo 0 || echo 1
        return 0
    fi
    if [[ -f "$PERF_FILE" ]] && command -v python3 >/dev/null 2>&1; then
        python3 -c '
import json
try:
    with open("'"$PERF_FILE"'") as f:
        print(1 if json.load(f).get("auto_pool", True) else 0)
except Exception:
    print(1)
' 2>/dev/null && return 0
    fi
    echo 1
}

# integer value from perf.json, $2 when missing/invalid
perf_get_int() {
    local key="$1" def="$2"
    [[ -f "$PERF_FILE" ]] && command -v python3 >/dev/null 2>&1 || { echo "$def"; return 0; }
    python3 -c '
import json
try:
    with open("'"$PERF_FILE"'") as f:
        print(int(json.load(f).get("'"$key"'", '"$def"')))
except Exception:
    print('"$def"')
' 2>/dev/null || echo "$def"
}

# string value from perf.json, $2 when missing
perf_get_str() {
    local key="$1" def="${2:-}"
    [[ -f "$PERF_FILE" ]] && command -v python3 >/dev/null 2>&1 || { echo "$def"; return 0; }
    python3 -c '
import json
try:
    with open("'"$PERF_FILE"'") as f:
        v = json.load(f).get("'"$key"'")
    print(v if isinstance(v, str) else "'"$def"'")
except Exception:
    print("'"$def"'")
' 2>/dev/null || echo "$def"
}

# perf_frpc_extra_lines tcp|udp: per-proxy lines from the Performance tab
# (bandwidth limit on both, health check on tcp). PROXY protocol is written
# by the callers, which know the setup choice.
perf_frpc_extra_lines() {
    local kind="$1" bw
    bw=$(perf_get_int bandwidth_limit_mb 0)
    [[ "$bw" =~ ^[0-9]+$ ]] && (( bw > 0 && bw <= 10000 )) && printf 'transport.bandwidthLimit = "%sMB"\ntransport.bandwidthLimitMode = "client"\n' "$bw"
    if [[ "$kind" == "tcp" ]]; then
        [[ -f "$PERF_FILE" ]] && grep -q '"health_check"[[:space:]]*:[[:space:]]*true' "$PERF_FILE" && \
            printf 'healthCheck.type = "tcp"\nhealthCheck.timeoutSeconds = 3\nhealthCheck.maxFailed = 3\nhealthCheck.intervalSeconds = 10\n'
    fi
    return 0
}

# pool_clamp VALUE MIN MAX
pool_clamp() {
    local v="$1" lo="$2" hi="$3"
    [[ "$v" =~ ^[0-9]+$ ]] || v="$lo"
    (( v < lo )) && v="$lo"
    (( v > hi )) && v="$hi"
    echo "$v"
}

# RAM ceiling for maxPoolCount: budget 10% of RAM at ~64KB per pooled work conn
# => cap = RAM_MB * 1024 * 0.10 / 64 = RAM_MB * 8 / 5, clamped to [AUTOPOOL_MAXPOOL_MIN, AUTOPOOL_MAXPOOL_MAX].
pool_ram_cap() {
    local ram="${AUTOPOOL_RAM_MB:-}"
    [[ "$ram" =~ ^[0-9]+$ ]] || ram=$(awk '/^MemTotal:/ {printf "%d", $2 / 1024}' /proc/meminfo 2>/dev/null)
    [[ "$ram" =~ ^[0-9]+$ && "$ram" -gt 0 ]] || ram=1024
    pool_clamp $(( ram * 8 / 5 )) "$AUTOPOOL_MAXPOOL_MIN" "$AUTOPOOL_MAXPOOL_MAX"
}

# pool_max_cap: the maxPoolCount ceiling Auto Pool works under. The RAM cap,
# or perf.json frp_max_pool when the operator set that higher (the panel
# takes up to 2000), so a hub sized by hand is not pulled back to 500.
pool_max_cap() {
    local cap want
    cap=$(pool_ram_cap)
    want=$(perf_get_int frp_max_pool 0)
    [[ "$want" =~ ^[0-9]+$ ]] || want=0
    (( want > 2000 )) && want=2000
    (( want > cap )) && cap="$want"
    echo "$cap"
}

# state file accessors (auto_pool.json)
autopool_state_get() { # $1=key $2=default
    local def="${2:-}"
    [[ -f "$AUTO_POOL_STATE" ]] && command -v python3 >/dev/null 2>&1 || { echo "$def"; return 0; }
    python3 - "$AUTO_POOL_STATE" "$1" "$def" <<'PY' 2>/dev/null || echo "$def"
import json, sys
path, key, default = sys.argv[1:4]
try:
    with open(path) as f:
        v = json.load(f).get(key, default)
    print(str(v).lower() if isinstance(v, bool) else v)
except Exception:
    print(default)
PY
}

autopool_state_set() { # key=value ...  (ints / true / false stay typed)
    command -v python3 >/dev/null 2>&1 || return 0
    mkdir -p "$(dirname "$AUTO_POOL_STATE")" 2>/dev/null || true
    python3 - "$AUTO_POOL_STATE" "$@" <<'PY' 2>/dev/null || true
import json, os, sys
path = sys.argv[1]
try:
    with open(path) as f:
        d = json.load(f)
except Exception:
    d = {}
for kv in sys.argv[2:]:
    k, _, v = kv.partition("=")
    if v in ("true", "false"):
        d[k] = (v == "true")
    else:
        try:
            d[k] = int(v)
        except ValueError:
            d[k] = v
with open(path + ".tmp", "w") as f:
    json.dump(d, f, indent=2)
os.chmod(path + ".tmp", 0o600)
os.replace(path + ".tmp", path)
PY
}

# THE helper every frps/frpc writer uses. Prints "<poolCount> <maxPoolCount>".
# maxPoolCount is always >= 1.5 * poolCount; auto mode keeps poolCount <= 2/3 of the RAM cap so that holds.
pool_effective_values() {
    local cap pool maxp
    cap=$(pool_ram_cap)
    if [[ "$(perf_get_auto_pool)" == "1" ]]; then
        cap=$(pool_max_cap)
        local hi=$(( cap * 2 / 3 ))
        (( hi > AUTOPOOL_MAX )) && hi="$AUTOPOOL_MAX"
        (( hi < AUTOPOOL_MIN )) && hi="$AUTOPOOL_MIN"
        pool=$(pool_clamp "$(autopool_state_get pool "$AUTOPOOL_MIN")" "$AUTOPOOL_MIN" "$hi")
        maxp="$cap"
    else
        pool=$(pool_clamp "$(perf_get_int frp_pool_count "$AUTOPOOL_MIN")" 2 1000)
        maxp=$(perf_get_int frp_max_pool 0)
        (( maxp >= 10 )) || maxp="$cap"
    fi
    local need=$(( (pool * 3 + 1) / 2 ))
    (( maxp < need )) && maxp="$need"
    echo "$pool $maxp"
}

# rewrite "<key> = N" in a toml header (before the first [[proxies]]); appends when missing
autopool_set_toml_key() { # $1=file $2=key $3=value
    local f="$1" key="$2" val="$3"
    [[ -f "$f" ]] || return 1
    if grep -Eq "^[[:space:]]*${key}[[:space:]]*=" "$f"; then
        sed -i -E "s|^([[:space:]]*${key}[[:space:]]*=[[:space:]]*).*|\1${val}|" "$f"
    else
        local hdr_end
        hdr_end=$(grep -n -m1 -E '^\[\[' "$f" | cut -d: -f1)
        if [[ -n "$hdr_end" ]]; then
            sed -i "$((hdr_end - 1))a ${key} = ${val}" "$f"
        else
            printf '%s = %s\n' "$key" "$val" >> "$f"
        fi
    fi
}

autopool_live_toml_int() { # $1=file $2=key
    grep -E "^[[:space:]]*$2[[:space:]]*=" "$1" 2>/dev/null | head -1 | sed -E 's/.*=[[:space:]]*([0-9]+).*/\1/'
}

# "work connection pool is full" lines logged by frpc since epoch $1
autopool_count_errors() {
    local since="$1" n=0
    if command -v journalctl >/dev/null 2>&1; then
        n=$(journalctl -u frpc --since "$(date -d "@${since}" '+%Y-%m-%d %H:%M:%S' 2>/dev/null)" --no-pager -q 2>/dev/null \
            | grep -c 'work connection pool is full')
    elif [[ -f "${AUTOPOOL_LOG_FILE:-/var/log/frpc.log}" ]]; then
        n=$(tail -n 2000 "${AUTOPOOL_LOG_FILE:-/var/log/frpc.log}" 2>/dev/null | grep -c 'work connection pool is full')
    fi
    [[ "$n" =~ ^[0-9]+$ ]] || n=0
    echo "$n"
}

# Established TCP conns to the hub (control + idle pool + in-flight work conns). "tunnel total"
autopool_conn_counts() { # $1=hub port
    local total tunnel=0
    total=$(ss -Htn state established 2>/dev/null | wc -l)
    [[ -n "$1" ]] && tunnel=$(ss -Htn state established "( dport = :$1 )" 2>/dev/null | wc -l)
    echo "$tunnel $total"
}

autopool_free_mb() {
    awk '/^MemAvailable:/ {printf "%d", $2 / 1024}' /proc/meminfo 2>/dev/null || echo 1024
}

# 1 when 1-min load exceeds 2x CPU count
autopool_cpu_hot() {
    local l ncpu
    l=$(awk '{printf "%d", $1 * 100}' /proc/loadavg 2>/dev/null)
    ncpu=$(nproc 2>/dev/null || echo 1)
    [[ "$l" =~ ^[0-9]+$ ]] || l=0
    (( l > ncpu * 200 )) && echo 1 || echo 0
}

# Called once a minute from watchdog_tick. Spoke: size frpc poolCount from pool-full errors, user
# conns and CPU/RAM; scale up x1.5 at once, scale down x0.8 only after AUTOPOOL_DOWN_QUIET quiet ticks.
# A change reaches frpc via a restart (never frps) only when <AUTOPOOL_LOW_CONNS user conns are active
# or errors are severe, and never within AUTOPOOL_COOLDOWN of the previous restart.
# Hub: never restarts frps; it only raises maxPoolCount in the toml and flags frps_restart_needed.
autopool_tick() {
    [[ "$(perf_get_auto_pool)" == "1" ]] || return 0
    local now cap
    now=$(date +%s)
    cap=$(pool_max_cap)

    if [[ ! -f "${CONFIG_DIR}/frpc.toml" ]]; then
        local f live want need=0 f_ok=0
        read -r _ want <<< "$(pool_effective_values)"
        for f in "${CONFIG_DIR}"/frps*.toml; do
            [[ -f "$f" ]] || continue
            f_ok=1
            live=$(autopool_live_toml_int "$f" transport.maxPoolCount)
            if [[ -z "$live" ]] || (( live < want )); then
                autopool_set_toml_key "$f" transport.maxPoolCount "$want"
                need=1
            fi
        done
        [[ "$f_ok" -eq 1 ]] || return 0
        if [[ "$need" -eq 1 ]]; then
            autopool_state_set max_pool="$want" frps_restart_needed=true last_tick="$now" \
                last_decision=hub_raise_max "last_reason=maxPoolCount raised to ${want} in frps toml; restart frps when idle to apply"
        else
            autopool_state_set max_pool="$want" last_tick="$now"
        fi
        return 0
    fi

    local pool applied last_tick last_restart quiet hi
    hi=$(( cap * 2 / 3 ))
    (( hi > AUTOPOOL_MAX )) && hi="$AUTOPOOL_MAX"
    (( hi < AUTOPOOL_MIN )) && hi="$AUTOPOOL_MIN"
    applied=$(autopool_live_toml_int "${CONFIG_DIR}/frpc.toml" transport.poolCount)
    [[ "$applied" =~ ^[0-9]+$ ]] || applied="$AUTOPOOL_MIN"
    pool=$(pool_clamp "$(autopool_state_get pool "$applied")" "$AUTOPOOL_MIN" "$hi")
    last_tick=$(autopool_state_get last_tick $(( now - 60 )))
    last_restart=$(autopool_state_get last_restart 0)
    quiet=$(autopool_state_get quiet_ticks 0)
    [[ "$last_tick" =~ ^[0-9]+$ ]] || last_tick=$(( now - 60 ))
    [[ "$last_restart" =~ ^[0-9]+$ ]] || last_restart=0
    [[ "$quiet" =~ ^[0-9]+$ ]] || quiet=0

    local hub_port errs counts tunnel total active free_mb hot
    hub_port=$(autopool_live_toml_int "${CONFIG_DIR}/frpc.toml" serverPort)
    errs=$(autopool_count_errors "$last_tick")
    counts=$(autopool_conn_counts "$hub_port")
    read -r tunnel total <<< "$counts"
    active=$(( tunnel - 1 - applied ))
    (( active < 0 )) && active=0
    free_mb=$(autopool_free_mb)
    hot=$(autopool_cpu_hot)

    local decision="hold" reason="steady" new="$pool"
    if (( free_mb < AUTOPOOL_MIN_FREE_MB )) && (( errs > 0 || active > pool )); then
        reason="free RAM ${free_mb}MB below ${AUTOPOOL_MIN_FREE_MB}MB, not scaling up"
        quiet=0
    elif (( errs > 0 )) || { (( active > pool )) && [[ "$hot" -eq 0 ]]; }; then
        quiet=0
        new=$(( (pool * 3 + 1) / 2 ))
        (( new <= pool )) && new=$(( pool + 1 ))
        new=$(pool_clamp "$new" "$AUTOPOOL_MIN" "$hi")
        if (( new > pool )); then
            decision="scale_up"
            (( errs > 0 )) && reason="${errs} pool-full errors since last tick" || reason="${active} active conns exceed pool ${pool}"
        else
            reason="at ceiling ${hi} (errors=${errs})"
        fi
    elif (( errs == 0 )) && [[ "$hot" -eq 0 ]] && (( active < pool )); then
        quiet=$(( quiet + 1 ))
        if (( quiet >= AUTOPOOL_DOWN_QUIET )) && (( pool > AUTOPOOL_MIN )); then
            new=$(( pool * 4 / 5 ))
            (( new < active )) && new="$active"
            new=$(pool_clamp "$new" "$AUTOPOOL_MIN" "$hi")
            if (( new < pool )); then
                decision="scale_down"
                reason="${quiet} quiet ticks"
                quiet=0
            else
                new="$pool"
            fi
        else
            reason="quiet ${quiet}/${AUTOPOOL_DOWN_QUIET}"
        fi
    else
        quiet=0
        reason="busy (active=${active} load_hot=${hot})"
    fi
    pool="$new"

    local last_change; last_change=$(autopool_state_get last_change 0)
    [[ "$decision" == "scale_up" || "$decision" == "scale_down" ]] && last_change="$now"
    local max_pool="$cap" need_max=$(( (pool * 3 + 1) / 2 ))
    (( max_pool < need_max )) && max_pool="$need_max"

    # a pending change (state pool != live poolCount) reaches frpc only through the restart gate
    if (( pool != applied )); then
        local since=$(( now - last_restart ))
        if (( since < AUTOPOOL_COOLDOWN )); then
            decision="deferred"; reason="${reason}; cooldown $(( AUTOPOOL_COOLDOWN - since ))s left"
        elif (( active < AUTOPOOL_LOW_CONNS )) || (( errs >= AUTOPOOL_SEVERE_ERRS )); then
            autopool_set_toml_key "${CONFIG_DIR}/frpc.toml" transport.poolCount "$pool"
            systemctl restart frpc >/dev/null 2>&1 || true
            applied="$pool"; last_restart="$now"
            [[ "$decision" == "deferred" || "$decision" == "hold" ]] && decision="applied"
            reason="${reason}; frpc restarted"
        else
            decision="deferred"; reason="${reason}; ${active} active conns, waiting for <${AUTOPOOL_LOW_CONNS}"
        fi
    fi

    autopool_state_set pool="$pool" max_pool="$max_pool" applied_pool="$applied" quiet_ticks="$quiet" \
        last_tick="$now" last_restart="$last_restart" last_change="$last_change" last_decision="$decision" \
        "last_reason=${reason}" errors_last_tick="$errs" active_conns="$active" tunnel_conns="$tunnel" \
        total_conns="$total" free_mb="$free_mb" cpu_hot="$hot" role=foreign
}

# ---- input validation (same rules as the web panel: IPv4, port 1-65535) ----
is_valid_ip() {
    [[ "$1" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || return 1
    local IFS=. a b c d o
    read -r a b c d <<<"$1"
    for o in "$a" "$b" "$c" "$d"; do
        ((10#$o <= 255)) || return 1
    done
}

# is_valid_ip6 ADDR: an IPv6 literal, without brackets, zone or prefix length.
is_valid_ip6() {
    local s=$1 g n=0
    [[ "$s" == *:* && "$s" =~ ^[0-9A-Fa-f:]+$ && "$s" != *:::* && "$s" != *::*::* ]] || return 1
    [[ "$s" == :* && "$s" != ::* ]] && return 1
    [[ "$s" == *: && "$s" != *:: ]] && return 1
    local IFS=:
    for g in $s; do
        [[ -z "$g" ]] && continue
        ((${#g} <= 4)) || return 1
        n=$((n + 1))
    done
    if [[ "$s" == *::* ]]; then ((n <= 7)); else ((n == 8)); fi
}

is_valid_ip_any() { is_valid_ip "$1" || is_valid_ip6 "$1"; }

# hostport HOST PORT: "HOST:PORT", with an IPv6 literal in brackets.
hostport() {
    local h=${1#[}
    h=${h%]}
    if [[ "$h" == *:* ]]; then echo "[$h]:$2"; else echo "$h:$2"; fi
}

# hostonly HOST:PORT: the host, without the brackets of an IPv6 literal.
hostonly() {
    local h=${1%:*}
    h=${h#[}
    echo "${h%]}"
}

is_valid_port() {
    [[ "$1" =~ ^[0-9]+$ ]] && ((10#$1 >= 1 && 10#$1 <= 65535))
}

# expand_ports "443, 1051-1060 2083" -> "443 1051 1052 ... 1060 2083". FRP
# forwards a port to the same port on the other server, so every port of a
# range becomes its own proxy. Bad entries are dropped, a repeat is kept once,
# and the list stops at 1000 ports (the panel's limit) with a warning.
expand_ports() {
    local __in=${1:-} __t __lo __hi __n __out="" __count=0 __max=1000
    local -a __toks
    local -A __seen=()
    read -ra __toks <<< "${__in//,/ }"
    for __t in "${__toks[@]}"; do
        if [[ "$__t" =~ ^([0-9]+)-([0-9]+)$ ]]; then
            __lo=${BASH_REMATCH[1]} __hi=${BASH_REMATCH[2]}
            is_valid_port "$__lo" && is_valid_port "$__hi" || continue
            __lo=$((10#$__lo)) __hi=$((10#$__hi))
            ((__lo < __hi)) || continue
        elif is_valid_port "$__t"; then
            __lo=$((10#$__t)) __hi=$__lo
        else
            continue
        fi
        for ((__n = __lo; __n <= __hi; __n++)); do
            [[ -n "${__seen[$__n]:-}" ]] && continue
            if ((__count >= __max)); then
                echo -e "${YELLOW:-}[!] More than ${__max} ports: only the first ${__max} are forwarded.${NC:-}" >&2
                echo "${__out# }"
                return 0
            fi
            __seen[$__n]=1
            __out="$__out $__n"
            __count=$((__count + 1))
        done
    done
    echo "${__out# }"
}


//! Public market data only. No account endpoints, credentials or arbitrary URLs.
//! One bounded, independent task per socket. Node owns market rotation,
//! decision timestamps, pricing and persistence. FIFO per connection.
#![forbid(unsafe_code)]
use futures_util::{SinkExt, StreamExt};
use std::collections::HashMap;
use std::io::{self, Write};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::io::AsyncBufReadExt;
use tokio::sync::oneshot;
use tokio::time::{interval, timeout, Duration, MissedTickBehavior};
use tokio_tungstenite::{connect_async_with_config, tungstenite::{protocol::WebSocketConfig, Message}};

const MARKET: &str = "wss://ws-subscriptions-clob.polymarket.com/ws/market";
const DUBLIN: &str = "wss://nex-gateway.prod.defi.euw2.polymarket.sh/ws/market";
const FAST: &str = "wss://stream.binance.com:443/ws/btcusdt@trade";
const SPOT: &str = "wss://stream.binance.com:443/ws/btcusdt@kline_1s";
const MAX: usize = 2 * 1024 * 1024;
use std::sync::atomic::{AtomicUsize, Ordering};
static BYTES: AtomicUsize = AtomicUsize::new(0);
type Tx = SyncSender<Vec<u8>>;

fn clock() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

#[derive(Debug)]
enum Action {
    Open(&'static str, Option<String>),
    Park(String),
    Wake,
    Close,
}
fn parse(s: &str) -> Option<(u32, Action)> {
    let v: Vec<&str> = s.split_ascii_whitespace().collect();
    let id = v.first()?.parse::<u32>().ok().filter(|n| *n > 0)?;
    let token = |x: &str| !x.is_empty() && x.len() <= 78 && x.bytes().all(|n| n.is_ascii_digit());
    Some((id,match v.as_slice() {
        [_, "close"] => Action::Close,
        [_, "wake"] => Action::Wake,
        [_, "trade"] => Action::Open(FAST,None),
        [_, "candle"] => Action::Open(SPOT,None),
        [_, cmd, a, b, mode] if matches!(*cmd, "market" | "park") && token(a) && token(b) && a != b && matches!(*mode,"0"|"1") => {
            let sub = serde_json::json!({"type":"market","assets_ids":[a,b],"initial_dump":true,"custom_feature_enabled": *mode=="1"});
            if *cmd=="park" {Action::Park(sub.to_string())}else{Action::Open(MARKET,Some(sub.to_string()))}
        }
        _ => return None,
    }))
}

// [length, connection ID, local receive time in ms, kind, UTF-8 bytes].
// On overflow terminate the relay. The supervisor invalidates every book
// instead of allowing an unreported frame gap or an unbounded price backlog.
fn frame(id:u32, kind:u8, payload:&[u8]) -> Vec<u8> {
    let mut v=Vec::with_capacity(17+payload.len());
    v.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    v.extend_from_slice(&id.to_le_bytes());
    v.extend_from_slice(&clock().to_le_bytes());
    v.push(kind);
    v.extend_from_slice(payload);
    v
}
fn emit(tx:&Tx,id:u32,kind:u8,payload:&[u8]) {
    if payload.len()>MAX || BYTES.fetch_add(payload.len()+17,Ordering::Relaxed) > 10*1024*1024 || tx.try_send(frame(id,kind,payload)).is_err(){
        std::process::exit(75);
    }
}
// Emit a fixed category only. A peer's free-text reason never enters the log.
fn close_kind(code:u16, reason:&str) -> &'static str {
    match code {
        1013 => "retry_1013",
        1000 if reason.trim().eq_ignore_ascii_case("all subscribed assets resolved") => "resolved",
        1000 => "normal",
        _ => "closed",
    }
}
fn endpoint(url:&'static str,private:bool)->&'static str {
    if private && url==MARKET {DUBLIN} else {url}
}
async fn pump(tx:&Tx,id:u32,url:&str,sub:Option<String>,wake:Option<oneshot::Receiver<()>>) -> Result<(), &'static str> {
    let cfg=WebSocketConfig::default().max_frame_size(Some(MAX)).max_message_size(Some(MAX))
        .read_buffer_size(65536).write_buffer_size(0).max_write_buffer_size(MAX);
    let (mut socket,_)=timeout(Duration::from_secs(8),
        connect_async_with_config(url, Some(cfg), true)).await
        .map_err(|_|"timeout")?.map_err(|_|"connect")?;
    let ping = sub.is_some();
    let parked=wake.is_some();
    if let Some(mut signal)=wake {
        // Keep only the public transport open. The first snapshot is requested
        // after a real decision and cannot change the side or size of the order.
        emit(tx,id,1,b"");
        // The first outbound message must be a subscription, not a PING.
        // Native protocol pings from the server are still acknowledged.
        loop {
            tokio::select! {
                result=&mut signal=>if result.is_ok(){break}else{return Ok(())},
                msg=socket.next()=>match msg {
                    Some(Ok(Message::Ping(_)))=>socket.flush().await.map_err(|_|"pong")?,
                    Some(Ok(Message::Pong(_)))=>(),
                    Some(Ok(Message::Text(t))) if t.as_str()=="PONG"=>(),
                    Some(Ok(Message::Close(Some(c))))=>return Err(close_kind(c.code.into(),c.reason.as_str())),
                    _=>return Err("standby"),
                },
            }
        }
    }
    if let Some(sub) = sub {
        socket.send(Message::Text(sub.into())).await.map_err(|_|"subscribe")?;
    }
    if !parked {emit(tx,id,1,b"")}
    let mut keepalive=interval(Duration::from_secs(8));
    keepalive.set_missed_tick_behavior(MissedTickBehavior::Skip);
    keepalive.tick().await;
    loop {
        tokio::select! {
            _=keepalive.tick(),if ping=>{
                socket.send(Message::Text("PING".into())).await.map_err(|_|"ping")?;
            }
            next=socket.next()=>{
                match next {
                    Some(Ok(Message::Text(t))) => if t.as_str()!="PONG" {emit(tx,id,2,t.as_bytes())},
                    Some(Ok(Message::Ping(_))) => socket.flush().await.map_err(|_|"pong")?,
                    Some(Ok(Message::Pong(_)))=>(),
                    Some(Ok(Message::Close(Some(c))))=>return Err(close_kind(c.code.into(),c.reason.as_str())),
                    Some(Ok(Message::Close(None)))|None=>return Ok(()),
                    _=>return Err("read"),
                }
            }
        }
    }
}

#[tokio::main(flavor="current_thread")]
async fn main() {
    // A panic in a single socket must also invalidate the parent subscriptions.
    std::panic::set_hook(Box::new(|_| std::process::exit(70)));
    rustls::crypto::ring::default_provider().install_default().expect("TLS provider");
    // A separate writer prevents a brief wait for Node from blocking TLS reads.
    let (tx,rx)=sync_channel::<Vec<u8>>(8192);
    std::thread::spawn(move || {
        let stdout=io::stdout();
        let mut out=stdout.lock();
        let mut buf=Vec::with_capacity(65536);
        while let Ok(first)=rx.recv() {
            buf.clear();
            buf.extend_from_slice(&first);
            while buf.len()<65536 {
                if let Ok(v)=rx.try_recv(){buf.extend_from_slice(&v)}else{break}
            }
            BYTES.fetch_sub(buf.len(),Ordering::Relaxed);
            if out.write_all(&buf).and_then(|_|out.flush()).is_err(){std::process::exit(0)}
        }
    });
    let private=std::env::var("PULSE_DUBLIN_LINK").as_deref()==Ok("1");
    let mut jobs:HashMap<u32,(tokio::task::JoinHandle<()>,Option<oneshot::Sender<()>>)>=HashMap::new();
    let mut input=tokio::io::BufReader::new(tokio::io::stdin()).lines();
    loop {
        let line = match input.next_line().await {
            Ok(Some(line)) => line,
            Ok(None) => break,
            Err(_) => std::process::exit(74),
        };
        // Invalid commands are distinguishable from a clean parent shutdown.
        // Never log the input line or any token ids.
        let Some((id,action))=parse(&line) else {std::process::exit(64)};
        jobs.retain(|_,(task,_)|!task.is_finished());
        if let Action::Wake=action {
            if let Some((_,sender))=jobs.get_mut(&id){
                if let Some(w)=sender.take(){ let _=w.send(()); }
            }
            continue;
        }
        if let Some((old,_))=jobs.remove(&id){old.abort()}
        let (url,sub,sender,wake)=match action {
            Action::Open(url,sub)=>(url,sub,None,None),
            Action::Park(sub)=>{
                let (s,r)=oneshot::channel();
                (MARKET,Some(sub),Some(s),Some(r))
            }
            _=>continue,
        };
        // At most: two Binance, three current, three upcoming and one spare.
        if jobs.len()>=9 {emit(&tx,id,3,b"capacity");continue}
        let sink=tx.clone();
        let task=tokio::spawn(async move{
            let reason=pump(&sink,id,endpoint(url,private),sub,wake).await.err().unwrap_or("closed");
            emit(&sink,id,3,reason.as_bytes());
        });
        jobs.insert(id,(task,sender));
    }
    for (_,(task,_)) in jobs {task.abort()}
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tls_provider() {
        assert!(!rustls::crypto::ring::default_provider().cipher_suites.is_empty());
    }
    #[test]
    fn public_only() {
        assert!(parse("123 market 100 200 0").is_some());
        assert!(parse("1 market 100 100 0").is_none());
        assert!(parse("1 market -1 3 0").is_none());
        assert!(parse("1 wss://other").is_none());
        assert!(parse("1 trade x").is_none());
        assert!(parse("0 trade").is_none());
        assert!(parse("32 close").is_some());
        if let Some((_,Action::Open(MARKET,Some(s))))=parse("42 market 12 30 1") {
            let sub:serde_json::Value=serde_json::from_str(&s).unwrap();
            assert_eq!(sub["assets_ids"][0],"12");
            assert_eq!(sub["initial_dump"],true);
            assert_eq!(sub["custom_feature_enabled"],true);
        } else {panic!()}
    }
    #[test]
    fn public_default_and_only_market_opt_in() {
        assert_eq!(endpoint(MARKET,false),MARKET);
        assert_eq!(endpoint(MARKET,true),DUBLIN);
        assert_eq!(endpoint(FAST,true),FAST);
        assert_eq!(endpoint(SPOT,true),SPOT);
        assert_eq!(close_kind(1013,"all subscribed assets resolved"),"retry_1013");
        assert_eq!(close_kind(1000,"All subscribed assets resolved"),"resolved");
        assert_eq!(close_kind(1000,""),"normal");
        assert_eq!(close_kind(1001,"private text"),"closed");
        if let Some((_,Action::Park(s)))=parse("42 park 12 30 0") {
            let sub:serde_json::Value=serde_json::from_str(&s).unwrap();
            assert_eq!(sub["initial_dump"],true);
        } else {panic!()}
    }
    #[test]
    fn standby() {
        assert!(matches!(parse("7 wake"),Some((7,Action::Wake))));
        assert!(matches!(parse("3 park 12 34 0"),Some((3,Action::Park(_)))));
        assert!(parse("2 park 4 4 0").is_none());
        assert!(parse("3 park 1 4 9").is_none());
        assert!(parse("3 wake 4").is_none());
    }
    #[test]
    fn wire() {
        let a=frame(5,2,"🟢".as_bytes());
        assert_eq!(&a[..8], &[4,0,0,0,5,0,0,0]);
        assert_eq!(a[16],2);
        assert_eq!(a.len(),21);
    }
}

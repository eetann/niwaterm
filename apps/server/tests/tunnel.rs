//! 中継のチャネルで、サーバーのPCの`localhost:<port>`へ繋いで両方向に流せるかを確かめる

mod common;

use std::{
    io::{Read, Write},
    net::TcpListener,
    thread,
};

use common::{Client, start};
use niwaterm_protocol::tunnel::{TUNNEL_CHANNEL_BASE, TunnelClientMessage, TunnelServerMessage};

/// 中継のチャネルの次のメッセージ（制御チャネルのものは飛ばす）
fn next_tunnel(client: &mut Client, channel: u32) -> TunnelServerMessage {
    loop {
        let frame = client.frame().expect("connection closed");
        if frame.channel == channel {
            return TunnelServerMessage::decode(&frame.payload).unwrap();
        }
    }
}

#[test]
fn relays_bytes_to_a_local_port_both_ways() {
    // 届いたものを大文字にして返し、閉じる相手
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let echo = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        let mut buf = [0u8; 5];
        socket.read_exact(&mut buf).unwrap();
        socket.write_all(&buf.to_ascii_uppercase()).unwrap();
    });

    let server = start();
    let mut client = Client::attach(&server.socket);
    let channel = TUNNEL_CHANNEL_BASE + 1;
    client.send_frame(channel, &TunnelClientMessage::Open { port }.encode());
    client.send_frame(
        channel,
        &TunnelClientMessage::Data(b"hello".to_vec()).encode(),
    );
    let mut got = Vec::new();
    loop {
        match next_tunnel(&mut client, channel) {
            TunnelServerMessage::Data(data) => got.extend(data),
            TunnelServerMessage::Close(reason) => {
                assert_eq!(reason, "");
                break;
            }
        }
    }
    assert_eq!(got, b"HELLO");
    echo.join().unwrap();
}

#[test]
fn tells_why_it_could_not_connect() {
    // 空いたポートを掴んで放し、誰も待ち受けていない番号にする
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let server = start();
    let mut client = Client::attach(&server.socket);
    let channel = TUNNEL_CHANNEL_BASE + 2;
    client.send_frame(channel, &TunnelClientMessage::Open { port }.encode());
    let TunnelServerMessage::Close(reason) = next_tunnel(&mut client, channel) else {
        panic!("expected close");
    };
    assert!(reason.contains(&format!("localhost:{port}")), "{reason}");
}

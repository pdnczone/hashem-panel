# Hashem

Hashem builds and keeps up tunnels from an Iran server to foreign servers, from one web panel. This file fixes the words used for the people, servers and links in it, so the code, the panel and the guides say the same thing.

## Servers

**Iran hub** (or **hub**):
The Iran server. Users connect to its public ports, and it owns the **tunnels** to the **foreign servers**.
_Avoid_: Iran server in code and API names, master, gateway

**Foreign server**:
A server abroad that runs the services users want to reach and is joined to a **hub** by a **tunnel**. On the hub it is a **peer**.
_Avoid_: remote, backend, exit

**Peer**:
A **foreign server** as the hub records it, numbered from 1; peer 0 is the **tunnel** made in Setup.
_Avoid_: client, slave

**Central**:
The one panel that manages other servers. Its **nodes** join it.
_Avoid_: master, controller

**Node**:
A server managed by a **central**. It runs the **node core**, not a whole panel.
_Avoid_: agent, worker

**Node core**:
The same program as the panel, without the web page.

## Tunnels

**Tunnel** (or **link**):
One **hub** to **foreign server** connection, built on an **engine** and, for some engines, a **carrier**.
_Avoid_: connection, route

**Engine**:
The program that moves user traffic through a **tunnel** (FRP, Backhaul, Xray, SSH, Spoof, Bagher, Raket, Sarab).
_Avoid_: protocol, transport

**Carrier**:
How the packets of a GRE **tunnel** cross the internet (direct, WSS, 6to4, 4in6). Changing it is a **carrier swap**.
_Avoid_: transport, wrap (the panel's card is called the GRE wrap)

**Carrier swap**:
Moving a **tunnel** to another **carrier** on both servers, undone by itself if the new one fails.

**Setup bundle**:
The one string that the **hub** produces and a **foreign server** takes to join it.
_Avoid_: token, config blob

**Path test**:
A check, before a **tunnel** exists, of which **engines** and **carriers** get through between two servers.

## Staying up

**Pool**:
One public port on the **hub** served by several **tunnels**.

**Member**:
A **tunnel** in a **pool**.
_Avoid_: backend, target

**Cluster**:
Several servers joined so that one failure does not take users down.

**Linked hubs**:
Other **hubs** that a **hub** trusts and exchanges signed heartbeats with.

**Autopilot**:
Moves a **tunnel** that stays down to a **carrier** that gets through, within limits the owner sets.

**Watchdog**:
Watches every **tunnel** and restarts what is down.

**Sentinel**:
The add-on that watches **nodes** and tunnels and alerts, and keeps feeds for **customers**.

## Selling

**Customer**:
Someone who brings their own **foreign servers** to a **hub** and is sold a **plan**.
_Avoid_: client, user (users are the people who connect to the **hub**)

**Plan**:
The days, volume and speed a **customer** gets; their **tunnels** stop when it ends.

**Pro**:
The licensed features, unlocked by one signed license key; GRE + FRP, the panel and updates are free.
_Avoid_: premium, paid

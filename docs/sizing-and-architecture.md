# Frontier Command Centre: Sizing and architecture

Example designs for Command Centre in three sizes, and how to grow, stay up and recover. They are examples to adapt to your organisation, not the only way to run it. For what each part needs, and the steps to run it, see [Running in Azure or AWS](running-in-azure-or-aws.md).

## Example sizes

| | Small | Medium | Large |
|---|---|---|---|
| **For** | A trial or a small team | Production | A large organisation |
| **People using AI** | Up to about 500 | Up to about 3,000 | Up to about 10,000 |
| **Runs on** | One server with Docker, or AWS or Azure | AWS or Azure | AWS or Azure |
| **Hubs** | 1 | 2, up to 4 when busy | 2, up to 8 when busy |
| **Each Hub** | 1 CPU, 2 GB | 1 CPU, 2 GB | 2 CPUs, 4 GB |
| **Collectors** | 1 | 2 | 2 |
| **Each collector** | 0.5 CPU, 1 GB | 0.5 CPU, 1 GB | 1 CPU, 2 GB |
| **Database** | 2 CPUs, 2 to 4 GB | 2 CPUs, 16 GB | 4 CPUs, 32 GB |
| **Disk to start** | 20 to 32 GB | 100 to 128 GB | 400 to 512 GB |
| **Standby database** | No | Yes | Yes |
| **If one part fails** | A short outage | It carries on | It carries on |

These are example sizes to start from, not limits. How much your people use AI matters as much as how many there are.

- **If you can't accept an outage, start at Medium**, however few people you have.
- **If you are between two sizes, choose the smaller** and [watch it](#what-to-watch). Moving up keeps your data.

## Example: Small

### On one server

Everything runs on one Linux server with Docker, as in the [README](../README.md#2-connect-claude-for-teams). Give it 2 CPUs, 8 GB of memory and 50 GB of disk.

![Example: Small on one server, a web server for HTTPS in front of the Hub and the collector, with PostgreSQL and the collector's queue on the same server and a daily backup kept elsewhere](diagrams/Small%20on%20one%20server.png)

You look after the server, its updates and [its backups](#backups).

### On AWS or Azure

One Hub, one collector and a small managed database. The cloud provider backs up the database.

![Example: Small on AWS, one Hub and one collector on ECS Fargate behind an Application Load Balancer, with RDS for PostgreSQL and the collector's queue on Amazon EFS](diagrams/Small%20on%20AWS.png)

![Example: Small on Azure, one Hub and one collector on Container Apps, with a managed PostgreSQL database and the collector's queue on Azure Files](diagrams/Small%20on%20Azure.png)

## Example: Medium

Two of everything, in different zones, and a standby database that takes over by itself.

![Example: Medium on AWS, two Hubs and two collectors across two zones behind an Application Load Balancer, with a main and a standby RDS database and the queue on Amazon EFS](diagrams/Medium%20on%20AWS.png)

![Example: Medium on Azure, two Hubs and two collectors across two zones behind Container Apps ingress, with a main and a standby PostgreSQL database and the queue on Azure Files](diagrams/Medium%20on%20Azure.png)

## Example: Large

The same example design as Medium, with bigger Hubs and collectors, more Hubs when it is busy, and a database twice the size.

![Example: Large on AWS, as Medium, with larger Hubs, up to eight when busy, and a database with 4 CPUs and 32 GB](diagrams/Large%20on%20AWS.png)

![Example: Large on Azure, as Medium, with larger Hubs, up to eight when busy, and a database with 4 CPUs and 32 GB](diagrams/Large%20on%20Azure.png)

### Keeping up with a day's work

The AI features send several requests to Claude at once and carry on until nothing is waiting. From our tests, a busy day from 10,000 people, about 40,000 prompts and 20,000 sessions, works out at about two hours of reading with the default models. A slower model takes longer.

What limits you is more likely to be your Claude API account than the servers: check that its rate limit and spend limit suit your size. At a limit, work waits and is read later. See [Indicative costs](costs.md).

## How the parts work together

- **Hubs share the work.** Any Hub can answer any page. The figures for the heavy organisation-wide pages are worked out once and shared through the database.
- **One Hub runs the scheduled jobs**, such as grading and briefings. If it stops, another takes over by itself, usually within a minute.
- **Collectors hold telemetry until the Hub accepts it.** It waits on disk, with room for days of activity, so nothing is lost while the Hub restarts or the database switches over.
- **The database does most of the work.** When Command Centre slows down, look there first.

## Disk

Allow about 1 KB for each record stored. A record is one prompt, one model call, one tool call or one usage measurement, so a busy day in Claude Code can create hundreds.

The best guide is your own use: after two weeks, compare the size of the database with its size at the start, then multiply the growth by the number of two-week periods you keep. Most activity is kept for 90 days by default, which is between six and seven. You can change this on **Admin → Data**. That sum assumes **Full purge**. The default, **Strip content**, removes the text but keeps many of the records, so allow for slower growth after 90 days.

On AWS and Azure, let the database's disk grow by itself. It can't be made smaller again.

## Moving up a size

| From | To | What to do | Interruption |
|---|---|---|---|
| One server | AWS or Azure | Back up the database, restore it into the new one, and use the same `CCC_ENCRYPTION_KEY` and `OTEL_ENDPOINT_SECRET`. Then point both addresses at the new deployment | While you move the data |
| Small | Medium | Add a second Hub and collector (on AWS, raise `OTEL_QUEUE_SLOTS` to 2), a bigger database and a standby | Short, while the database changes size |
| Medium | Large | Make the Hubs, collectors and database bigger, and allow more Hubs | Short, while the database changes size |

Before you move, take a backup. You can also grow one part at a time: more Hubs if they are busy, a bigger database if it is.

On Azure, turn on zone redundancy when you create the Container Apps environment, which needs a virtual network. It can't be added later, so do it at Small too if you may grow. For Medium and Large, also use zone-redundant storage for the queue, and put the standby database in another zone.

Each Hub can open 21 database connections, so eight Hubs need 168. Check your database allows more than that before you add Hubs.

## Staying up

| If this fails | Small | Medium and Large |
|---|---|---|
| **A Hub** | Pages stop until it restarts. Telemetry waits in the queue | The other Hub carries on |
| **A collector** | Claude's activity can't be received until it restarts | The other carries on, and a replacement delivers what the first had waiting |
| **The database** | Everything waits until it is back | The standby takes over, usually within a minute or two |
| **A whole zone** | An outage until you restore | It carries on from another zone |

None of these examples covers losing a whole region. For that, copy your database backups to a second region.

## Backups

Keep two things, in different places from Command Centre itself:

1. **The database.** On AWS and Azure, use the managed database's automatic backups. Keep at least seven days. On one server, [back it up yourself](troubleshooting.md#back-up-first) every day and copy the file to another machine.
2. **`CCC_ENCRYPTION_KEY`.** Without it, the integration keys and two-step sign-in codes saved in a restored database can't be read.

Try a restore before you rely on it. Take a backup before every update, because updates only go forward.

## What to watch

| Watch | Act when | What to do |
|---|---|---|
| **Database CPU** | Over 80% for much of the working day | Move to a bigger database |
| **Database disk** | Less than 20% left | Add disk, or keep data for less time |
| **Hub CPU** | At the most copies and still busy | Allow more copies |
| **Hub memory** | Over 85% | Give each Hub more memory |
| **The collector's queue** | Growing for more than an hour | Check the Hub and the database: the queue grows when the Hub isn't taking telemetry |
| **Classifier health**, on Admin → Work Pulse and Admin → Developer Pulse | The number waiting grows day after day | Check the Claude API key and its limits, then see [keeping up with a day's work](#keeping-up-with-a-days-work) |
| **System health**, on Admin → System | Any job is failing | Open it for the reason. [Switch on its alerts](configure-command-centre.md#system-health-and-telemetry-silence-alerts) |

On AWS and Azure, set up cloud alerts for the database, the Hubs and the queue.

# Testing

`cargo test`, `npm test`, `witty check --strict` and `witty test` run everywhere. What only means something in a container run as one user, with folders that belong to another, as WittyMediaServer runs on a NAS, is decided by the server's host, not by this module, so those tests are the host's: WittyModule's `crates/witty-host/src/browse.rs`.

## The user and group note

What the folder window says when a folder can't be read in a container needs two things:

- the host's answer for a folder it can't open (`note`: `denied` or `empty-mount`, and `access`: the user and group the server runs as, the folder in the way and who owns it). `witty-host`'s tests give it a container, a mount table and a user by hand, so they run on any machine: `cargo test -p witty-host browse` in WittyModule.
- the words for it, which are this module's (`src/help.rs`): `cargo test` here has `help_says_which_of_five_things_is_wrong`, `help_links_go_to_the_guide_and_name_no_folder` and `a_folder_the_host_cannot_read_gets_a_note_in_a_container`.

To see it end to end in a real container, on Linux or WSL with Docker, run `witty dev` (WittyModule) as user and group 999:10 in a container that has a folder owned by 1000:100 with mode 700, a folder inside it, and an empty volume, then open the Server folders page as an administrator and each of those folders:

- the folder owned by someone else, and the folder inside it, say "The container's user and group may be wrong", the second naming the folder above;
- the empty volume says "This folder may only look empty";
- an empty tmpfs says nothing (it is empty by design), and outside a container no folder says any of it.

That check has not been run for this port: this machine has no Docker.

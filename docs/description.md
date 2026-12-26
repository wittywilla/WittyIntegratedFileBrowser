Lets you choose a server's folders from any device. A browser's own folder window only sees the device it runs on, so without this a phone or a TV can't pick folders on the server, and you type the path instead.

- **Browse folders:** wherever WittyMediaServer asks for a folder, you click through the server's folders. A window lists the server's drives (with the space left) and usual folders, and what is in a folder: its folders and files, each file's kind, DVD and Blu-ray folders marked, sizes and dates. Go back, forward and up, type a path, filter, show hidden items, sort, and tick one folder or several. It works with the keyboard, touch, a mouse and a screen reader.
- **File manager:** with this module on, the web app has Settings, Files: the server's drives with the space left, and what each folder holds, to look at and not to change.
- **Server folders:** a simpler page in Settings, for the apps without a file manager, a TV's included. It is also a row you can add to any page, "Server drives and space".
- **In Docker and other containers:** when a folder can't be opened, or a mount point looks empty, it says which user and group the server runs as and who owns the folder, with a link to fixing it on UGREEN, Synology, QNAP, Unraid, TrueNAS SCALE, Asustor or plain Linux. Outside a container it says nothing of the kind.
- **It only reads.** Nothing is created, renamed or deleted, and no file is opened. A folder on another machine (`\\nas\share`) is never opened: mount it on the server first.

Only administrators can browse the server's folders.

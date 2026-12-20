# Your devices and sharing

PeerNotes has two separate ways to give access. They are in different places on purpose.

| You want to…                                                | Go to                                                | What the other side gets                                               |
| ----------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------- |
| Use your notes on another phone or computer **of your own** | **Settings → Your account & devices → Add a device** | Your whole account: every space, including your private Personal space |
| Work on one space **with another person**                   | Open the space, then **Share & members**             | Only that one space, with the role you pick                            |

Never use "Add a device" to give someone else access. It gives them your recovery
key and all your notes.

## Your account & devices

Your account is your 24-word recovery phrase. Every device you add uses the same account.

1. On a device you already use: **Settings → Your account & devices → Add a device**. An
   8-digit code and a QR code appear.
2. On the new device: choose to link to an existing account, then type the code or scan
   the QR.
3. On the first device, check the device name and tap **Allow**.

The new device must be fresh (no notes yet). The code works once and expires after
10 minutes.

**Restoring your account.** On a fresh install, enter your 24 words or open your recovery
file with its password. Your notes download when another device or your own always-on server
that still holds a copy comes online. If the app was closed in the middle of a phrase
restore, it asks for the phrase again.

**Removing another device.** In the device list, choose **Remove device**. The removed
device stops receiving new changes and can't send you edits. The option **Also erase this
device's notes the next time it connects** (on Android: **Remove and erase**) is on by
default: when that device comes online with PeerNotes running, it erases its notes, spaces
and keys and returns to the welcome screen. That only works if it does come online with
the app; until then it keeps the notes it already has. If a device was lost or stolen and
your notes are sensitive, treat the account as exposed.

**Logging out of this device.** **Settings → Your account & devices → Log out of this
device**. The device removes itself from your account, waits for one of your other devices
to receive that, then erases its notes, spaces and keys and restarts at the welcome screen.
Your other devices keep everything.

- If none of your other devices is online, the app says so and offers **Erase anyway**;
  your other devices then keep listing this one until you remove it there.
- If this is your only device, you must type `erase` to confirm deleting its notes and account
  keys. You can restore your account with a saved recovery phrase or file. To get your notes
  back, you need a copy elsewhere.
- On Android, your screen lock is asked first.

You can have up to 10 devices.

## Share & members

Sharing is per space. Your Personal space is private and cannot be shared; create a
shared space for notes you want to share. Folders cannot be shared on their own.

1. Open the shared space and choose **Share & members**.
2. Pick a role, then **Create code**. Send the 8-digit code (or show the QR) privately.
   Changing the role replaces the code.
3. When the other person enters the code, you see who wants to join and with which role.
   Tap **Allow** or **Deny**. Every join needs an admin's approval.

### Roles

| Role   | Can do                                                              |
| ------ | ------------------------------------------------------------------- |
| Owner  | Everything. Cannot be removed. Only the owner can delete the space. |
| Admin  | Invite people, change roles, remove people                          |
| Editor | Edit notes and folders                                              |
| Viewer | Read only                                                           |

The members list shows everyone with access, their role and how many devices they use.
Only admins can change roles or remove people. Nobody can change or remove the owner, and
a space always keeps at least one admin. To leave a space you are not the owner of,
choose **Leave**.

Removing a person stops their future changes and their devices drop the space. It cannot
take back notes they already copied.

## Folders in a space

- Folders belong to a space, and everyone in the space sees them. Viewers cannot create,
  rename, move or delete folders.
- Two folders in the same place cannot have the same name (capital letters don't count
  as different).
- New folders go to the end of their list. Drag a folder onto another folder to move it
  inside, or onto an empty part of the folder list to move it to the top level (on the
  phone: long-press, then **Move**). A folder cannot be moved into itself or into one of
  its own subfolders.
- Deleting a folder also deletes its subfolders and notes. Choose **Undo** to bring all of
  them back.

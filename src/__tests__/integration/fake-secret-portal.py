"""A stand-in for the desktop's secret portal: it gives every caller the same key."""

import os
import dbus
import dbus.lowlevel
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

DBusGMainLoop(set_as_default=True)
BUS = dbus.SessionBus()

def respond(sender, path):
    """Tell only the caller, as the real portal does: libsecret adds no match rule for a broadcast."""
    message = dbus.lowlevel.SignalMessage(path, "org.freedesktop.portal.Request", "Response")
    message.set_destination(sender)
    message.append(dbus.UInt32(0), dbus.Dictionary({}, signature="sv"), signature="ua{sv}")
    BUS.send_message(message)


class Portal(dbus.service.Object):
    @dbus.service.method("org.freedesktop.DBus.Properties", in_signature="ss", out_signature="v")
    def Get(self, interface, name):
        return dbus.UInt32(1)

    @dbus.service.method("org.freedesktop.portal.Secret", in_signature="ha{sv}", out_signature="o", sender_keyword="sender")
    def RetrieveSecret(self, fd, options, sender=None):
        path = f"/org/freedesktop/portal/desktop/request/{sender[1:].replace('.', '_')}/{options['handle_token']}"
        out = fd.take()
        os.write(out, b"k" * 64)
        os.close(out)
        GLib.idle_add(respond, sender, path)
        return dbus.ObjectPath(path)

name = dbus.service.BusName("org.freedesktop.portal.Desktop", BUS)
Portal(BUS, "/org/freedesktop/portal/desktop")
print("ready", flush=True)
GLib.MainLoop().run()

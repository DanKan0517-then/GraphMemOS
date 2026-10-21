#!/bin/sh
# Creates a tiny Python project with a deliberate bug, for the GraphMemOS demo.
#   ./demo/setup_demo.sh [folder]        default: ~/graphmemos-demo/shop-cart
# Safe to re-run: it refuses to touch a folder that already exists.
set -eu
DIR="${1:-$HOME/graphmemos-demo/shop-cart}"
[ -e "$DIR" ] && { echo "$DIR already exists — delete it first or pass another folder"; exit 1; }
mkdir -p "$DIR" && cd "$DIR"

cat > cart.py <<'PY'
"""A tiny shopping cart."""


def cart_total(items):
    """Total price of the cart. Each item is (name, unit_price, quantity)."""
    total = 0
    for name, price, qty in items:
        total += price
    return total
PY

cat > test_cart.py <<'PY'
import unittest

from cart import cart_total


class CartTotalTests(unittest.TestCase):
    def test_single_item(self):
        self.assertEqual(cart_total([("pen", 2.0, 1)]), 2.0)

    def test_quantity_is_counted(self):
        self.assertEqual(cart_total([("pen", 2.0, 3), ("book", 10.0, 1)]), 16.0)

    def test_empty_cart(self):
        self.assertEqual(cart_total([]), 0)


if __name__ == "__main__":
    unittest.main()
PY

git init -q
git config user.name "Demo" && git config user.email "demo@example.com"
git add . && git commit -qm "Add cart_total with tests"
echo "Created $DIR"
echo "Next: cd \"$DIR\" && code ."
